/* =========================================================
   AI 3줄 뉴스룸 — 기사 수집 프로그램 (Node.js 스크립트 1개)

   하는 일: 공공데이터포털 오픈API에서 정부 발표 자료를 받아 news.json으로 저장
     - 경제 정책: 재정경제부 보도자료 API   (공공누리 제1유형: 출처 표시하면 자유 이용)
     - 창업·중소기업: 중소벤처기업부 보도자료 API (이용허락범위 제한 없음, XML로 응답)

   실행 방법 (이 파일이 있는 폴더의 터미널에서)
     node fetch-news.js          → 기사를 받아 news.json 저장
     node fetch-news.js --peek   → 저장하지 않고, API가 보내 준 첫 기사의 모양만 보기

   흐름: ① 인증키 읽기 → ② API 요청 → ③ 응답에서 기사 목록 찾기
         → ④ 카드 모양으로 정리 → ⑤ news.json 저장

   ※ npm 설치 없이 Node.js 기본 기능만 사용 (Node.js 18 이상)
   ========================================================= */

const fs = require("fs");
const path = require("path");

const OUTPUT_FILE = path.join(__dirname, "news.json");
const ENV_FILE = path.join(__dirname, ".env");
const MAX_ARTICLES = 6;                         // 분야별로 저장할 기사 수
const PEEK_MODE = process.argv.includes("--peek"); // 실행할 때 --peek를 붙였는지

/* [3단계 설정] AI 요약 (Google Gemini API)
   - .env에 GEMINI_API_KEY=키 를 적으면 AI 요약, 없으면 2단계처럼 '원문 일부'를 사용
   - 모델 이름이 바뀌어 404가 나면 목록의 다음 모델로 자동으로 넘어감 */
const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/";
// 'latest'는 그 시점의 최신 모델을 가리키는 별명이라 모델이 바뀌어도 코드를 고칠 필요가 없음
// 앞 모델이 없거나(404) 붐비면(503) 다음 모델로 넘어감
const GEMINI_MODELS = ["gemini-flash-lite-latest", "gemini-flash-latest", "gemini-3.8-flash", "gemini-2.5-flash-lite"];
const AI_DELAY_MS = 4000; // 무료 한도(분당 요청 수)를 넘지 않도록 기사 사이에 4초 쉬기

/* ① .env 파일에서 인증키 읽기
   .env 내용 예:  DATA_GO_KR_KEY=발급받은키
   키를 코드에 직접 쓰지 않고 .env에 따로 두는 이유:
   .gitignore에 .env를 적어 두면 GitHub에 올라가지 않음 (기획서 5장 'API 키 노출' 대응) */
// [내 설명] .env 파일을 읽어서 공공데이터 API 키와 Gemini API 키를 꺼내 온다. (호출은 여기서 하지 않는다)
function readEnv() {
  const env = {};
  if (!fs.existsSync(ENV_FILE)) return env;

  const lines = fs.readFileSync(ENV_FILE, "utf8").split(/\r?\n/);
  lines.forEach(function (line) {
    const index = line.indexOf("=");
    if (index === -1 || line.trim().startsWith("#")) return; // '='가 없거나 # 주석이면 건너뜀
    const key = line.slice(0, index).trim();
    const value = line.slice(index + 1).trim();
    env[key] = value;
  });
  return env;
}

// 오늘에서 days일 전 날짜를 "20261206" 모양(한국 시간)으로 만드는 함수 — API 요청용
function yyyymmdd(daysAgo) {
  const date = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);
  return date.toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" }).replace(/-/g, "");
}

// 같은 날짜를 "2026-12-06" 모양(하이픈 포함)으로 — 중소벤처기업부 API용
function dashDate(daysAgo) {
  const date = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);
  return date.toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });
}

/* [설정] 가져올 API 목록
   - params: API에 함께 보낼 값 (공공데이터포털 명세에 적힌 이름 그대로)
   - source: 카드에 표시할 출처 이름 (공공누리 제1유형은 출처 표시가 조건) */
const SOURCES = {
  economy: {
    url: "https://apis.data.go.kr/1053000/brief/list", // End Point + 상세기능(/list)
    params: {
      start_date: yyyymmdd(7), // 최근 7일 동안의 보도자료
      end_date: yyyymmdd(0),
      page_no: 1,
      page_unit: 20,
      result_type: "json",    // XML 대신 JSON으로 받기
    },
    source: "재정경제부",
    /* 이 API는 원문 주소를 보내 주지 않음 → 글 번호(itemId)로 직접 만들기
       재정경제부 홈페이지 보도자료 주소 규칙: ...searchNttId1=MOSF_ + 15자리 글 번호
       예) itemId "0000080089" → MOSF_000000000080089 */
    makeLink: function (item) {
      if (!item.itemId) return "";
      return (
        "https://www.mofe.go.kr/nw/nes/detailNesDtaView.do?searchBbsId1=MOSFBBS_000000000028" +
        "&searchNttId1=MOSF_" + String(item.itemId).padStart(15, "0") +
        "&menuNo=4010100"
      );
    },
  },
  // 창업·중소기업 (news.json에서는 1단계부터 쓰던 이름 그대로 "issue" 칸에 저장)
  issue: {
    // End Point + 상세기능(/getPressList_v2) — 하루 호출 한도 100번
    url: "https://apis.data.go.kr/1421000/mssPressService_v2/getPressList_v2",
    params: {
      pageNo: 1,
      numOfRows: 20,
      startDate: dashDate(14), // 최근 14일 (이 API는 날짜를 2026-12-06 모양으로 받음)
      endDate: dashDate(0),
    },
    source: "중소벤처기업부",
  },
};

/* API마다 같은 정보를 다른 이름으로 보냄 (예: 제목이 title일 수도, TITLE일 수도)
   → 흔히 쓰는 이름 후보를 적어 두고, 응답에 있는 것을 골라 씀
   → --peek로 실제 이름을 확인한 뒤, 없으면 여기에 추가하면 됨 */
const FIELD_CANDIDATES = {
  title: ["title", "TITLE", "subject", "sj", "newsTitle", "cardTitle"],
  link: ["url", "URL", "link", "LINK_ADDR", "linkUrl", "detailUrl", "orgUrl", "viewUrl", "viewLink", "detailLink", "pageUrl"],
  date: ["regDate", "registDate", "REG_DT", "reg_date", "regDt", "date", "pubDate", "registDt", "createDate"],
  summary: ["summary", "SUMMARY", "contents", "dataContents", "content", "CONTENT", "cn", "description", "body"],
};

/* ② API 요청 보내기
   URLSearchParams가 한글·특수문자를 주소에 맞게 바꿔(인코딩) 줌
   → 그래서 인증키는 공공데이터포털의 'Decoding' 키를 넣어야 함 (두 번 인코딩 방지) */
// [내 설명] 공공데이터 API에 기사 목록을 요청한다. 중기부는 XML이라 <item> 부분을 잘라 내고,
//            재정경제부는 JSON 앞의 이상한 글자와 끝에 남는 쉼표를 고친 뒤 읽는다.
//            그래도 못 읽으면 응답을 debug 파일로 저장해서 어디가 깨졌는지 보여 준다.
async function requestAPI(category, sourceInfo, serviceKey) {
  const query = new URLSearchParams(Object.assign({ serviceKey: serviceKey }, sourceInfo.params));
  const response = await fetch(sourceInfo.url + "?" + query.toString(), {
    signal: AbortSignal.timeout(10000), // 10초 안에 응답이 없으면 포기
  });
  const text = await response.text();

  /* JSON으로 읽기 전에 청소하기
     - 맨 앞의 보이지 않는 표시(BOM, \uFEFF)가 있으면 JSON.parse가 실패함 → 지움
     - 본문 글자 안에 줄바꿈·탭 같은 '제어 문자'가 그대로 들어 있어도 실패함 → 띄어쓰기로 바꿈 */
  const cleaned = text.replace(/^\uFEFF/, "").replace(/[\u0000-\u001F]+/g, " ");

  // XML로 온 기사 목록이면(중소벤처기업부 API) XML 방식으로 읽어서 같은 모양으로 돌려줌
  if (cleaned.trim().startsWith("<") && /<item[\s>]/.test(cleaned)) {
    return { items: parseXMLItems(cleaned) };
  }

  // JSON으로 읽어 봄
  try {
    return JSON.parse(cleaned);
  } catch (firstError) {
    /* 그래도 안 되면 두 번째 청소 후 다시 시도
       ① 마지막 항목 뒤의 쉼표 지우기: [ {...}, ] → [ {...} ]
          (재정경제부 API가 이렇게 보냄. 자바스크립트는 괜찮지만 JSON 규칙에서는 오류)
       ② 허용되지 않는 역슬래시(\)를 '\\'로 바꾸기 (예: 본문에 "C:\자료") */
    const repaired = cleaned
      .replace(/,\s*([\]}])/g, "$1")
      .replace(/\\(?!["\\/bfnrtu])/g, "\\\\");
    try {
      return JSON.parse(repaired);
    } catch (error) {
      // JSON 모양({로 시작)인데도 실패 → 깨진 위치를 찾아서 보여 주고, 원본은 파일로 저장
      if (cleaned.trim().startsWith("{")) {
        const debugFile = path.join(__dirname, "debug-" + category + ".txt");
        fs.writeFileSync(debugFile, text, "utf8");
        const position = Number((error.message.match(/position (\d+)/) || [])[1]);
        const around = isNaN(position) ? "" : cleaned.slice(Math.max(0, position - 60), position + 40);
        throw new Error(
          "JSON 형식이 깨져 있음: " + error.message +
            (around ? "\n    깨진 곳 주변 → " + around : "") +
            "\n    원본 응답 저장: " + debugFile
        );
      }
    }
    // 인증키 오류 등은 JSON을 요청해도 XML로 오는 경우가 있음
    // 오류 이유가 담긴 태그를 찾아봄 (returnAuthMsg에 SERVICE_KEY_... 같은 구체적인 이유가 있음)
    const reason =
      text.match(/<returnAuthMsg>([^<]*)</) || text.match(/<errMsg>([^<]*)</) || text.match(/<resultMsg>([^<]*)</);
    throw new Error(
      "JSON이 아닌 응답 (HTTP " + response.status + ") " +
        (reason ? reason[1] : text.slice(0, 120).replace(/\s+/g, " "))
    );
  }
}

/* XML 응답에서 기사 목록 꺼내기
   공공데이터포털 XML은 보통 <items><item>기사1</item><item>기사2</item></items> 모양
   → <item> 하나를 { 태그이름: 내용 } 객체 하나로 바꿈
   예: <item><title>제목</title><viewUrl>주소</viewUrl></item> → { title: "제목", viewUrl: "주소" } */
function parseXMLItems(xml) {
  const itemBlocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || [];

  return itemBlocks.map(function (block) {
    const item = {};
    const inner = block.replace(/^<item[^>]*>/i, "").replace(/<\/item>$/i, "");
    // <태그이름>내용</태그이름> 을 차례로 찾기 (\1 = 앞에서 찾은 태그 이름과 같은 닫는 태그)
    const tagRegex = /<([A-Za-z_][\w.-]*)[^>]*>([\s\S]*?)<\/\1>/g;
    let match;
    while ((match = tagRegex.exec(inner)) !== null) {
      // <![CDATA[ ... ]]> 껍데기가 있으면 벗기기
      item[match[1]] = match[2].replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, "$1").trim();
    }
    return item;
  });
}

/* ③ 응답 JSON 안에서 '기사 목록'(객체가 들어 있는 배열)을 찾는 함수
   API마다 목록 위치가 다름 (result.items, response.body.items.item 등)
   → 응답을 안쪽까지 차례로 살펴보다가 처음 나오는 '객체 배열'을 기사 목록으로 봄 */
function findItemList(data) {
  if (Array.isArray(data)) {
    if (data.length > 0 && typeof data[0] === "object" && data[0] !== null) return data;
    return null;
  }
  if (data && typeof data === "object") {
    for (const key of Object.keys(data)) {
      const found = findItemList(data[key]);
      if (found) return found;
    }
    // 기사가 딱 1개면 배열이 아니라 객체 하나로 오는 API도 있음 → 배열로 감싸 줌
    if (data.item && typeof data.item === "object") return [data.item];
  }
  return null;
}

// 후보 이름들 중 실제로 값이 있는 첫 번째 것을 골라 돌려줌
function pickField(item, fieldName) {
  for (const name of FIELD_CANDIDATES[fieldName]) {
    if (item[name] !== undefined && item[name] !== null && String(item[name]).trim() !== "") {
      return String(item[name]);
    }
  }
  return "";
}

// &amp; 같은 HTML 표기를 원래 글자로 되돌리는 함수 (링크 주소에도 사용)
// 예: "card_id=661&amp;ref=..." → "card_id=661&ref=..."
function decodeEntities(text) {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&middot;/g, "·")
    .replace(/&lsquo;|&rsquo;/g, "'")
    .replace(/&ldquo;|&rdquo;/g, '"')
    .replace(/&hellip;/g, "…")
    .replace(/&ndash;|&mdash;/g, "-")
    .replace(/&#(\d+);/g, function (_, code) { return String.fromCharCode(Number(code)); }) // &#8226; 같은 숫자 표기
    .replace(/&amp;/g, "&"); // &amp;는 맨 마지막에 바꿔야 두 번 바뀌지 않음
}

// 보도자료 본문에 섞인 HTML 태그를 지우고 깔끔한 글자만 남김
// (XML에서는 본문 HTML이 &lt;p&gt; 처럼 한 번 더 감싸져 오기도 해서, 먼저 되돌린 뒤 태그를 지움)
function cleanText(text) {
  return decodeEntities(decodeEntities(text).replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/* 날짜를 "2026-12-06" 모양으로 바꾸는 함수
   API에 따라 "20261206", "2026-12-06 15:30:00", "11/29/2026 00:00:00"(월/일/연도) 등으로 옴 */
function toDateText(value) {
  const text = String(value || "");

  // "11/29/2026" 처럼 월/일/연도 순서인 경우 (재정경제부 API)
  const usStyle = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (usStyle) {
    return usStyle[3] + "-" + usStyle[1].padStart(2, "0") + "-" + usStyle[2].padStart(2, "0");
  }

  const digits = text.replace(/\D/g, ""); // 숫자만 남기기
  if (digits.length >= 8) {
    return digits.slice(0, 4) + "-" + digits.slice(4, 6) + "-" + digits.slice(6, 8);
  }
  // 날짜를 못 읽으면 오늘 날짜(한국 시간)
  return new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });
}

/* 요약 후보 글을 카드용 '최대 3줄'로 자르는 함수
   - 문장 끝(. ! ?)에서 나눔. 정부 자료는 "됩니다.바우처"처럼 마침표 뒤에 띄어쓰기가 없기도 해서
     ① 띄어쓰기가 있거나 ② 바로 한글·영어 대문자·여는 따옴표가 이어지면 나눔
     ("2.5%"처럼 숫자가 이어지는 마침표는 나누지 않음)
   - 한 줄은 최대 80자, 원문 전체가 아니라 앞부분만 사용 (3단계에서 AI 3줄 요약으로 바뀔 자리) */
function makeSummary(text) {
  if (!text) return ["요약할 내용이 없습니다. 원문을 확인하세요."];

  const lines = text
    .split(/(?<=[.!?][”’"]?)(?:\s+|(?=[가-힣A-Z“"]))/)
    // 요약에 쓸모없는 줄 빼기: "※ 자세한 내용은 첨부…", "문의: 담당자…", 너무 짧은 조각,
    // 담당자 전화번호가 들어 있는 줄(예: 044-215-4833) — 개인 연락처는 카드에 보일 필요가 없음
    .filter(function (line) {
      const trimmed = line.trim();
      return (
        !/^(※|문의|\*|▪|■|□|○|◦|·|-)/.test(trimmed) && // 일정·참석자 같은 목록 줄 빼기
        !/일시|장소|참석자/.test(trimmed.slice(0, 12)) &&
        !/\d{2,4}-\d{3,4}-\d{4}/.test(trimmed) &&
        trimmed.length >= 6
      );
    });

  if (lines.length === 0) return ["요약할 내용이 없습니다. 원문을 확인하세요."];

  return lines
    .slice(0, 3)
    .map(function (line) {
      return line.length > 80 ? line.slice(0, 80) + "…" : line;
    });
}

// ④ API 기사 하나 → 카드에 필요한 모양 (1단계부터 쓰던 news.json 형식 그대로)
// [내 설명] API에서 받은 기사 하나를 news.json에 들어갈 모양(제목, 요약, 출처, 날짜, 링크)으로 바꾼다.
//            화면에 카드를 그리는 건 이 함수가 아니라 script.js의 createCard()다.
function toCardData(item, sourceInfo) {
  // 링크: 응답에 주소가 있으면 그대로, 없으면 SOURCES에 적어 둔 makeLink로 직접 만들기
  let link = decodeEntities(pickField(item, "link")).trim(); // &amp; → &
  if (!link && sourceInfo.makeLink) {
    link = sourceInfo.makeLink(item);
  }

  return {
    title: cleanText(pickField(item, "title")),
    summary: makeSummary(cleanText(pickField(item, "summary"))),
    summaryType: "source", // "source" = 원문 앞부분, 3단계에서 AI가 요약하면 "ai"
    source: sourceInfo.source,
    date: toDateText(pickField(item, "date")),
    link: link,
  };
}

// 이전 news.json 읽기 → 어떤 API가 실패하면 그 분야는 예전 기사를 그대로 사용
function readOldNews() {
  try {
    return JSON.parse(fs.readFileSync(OUTPUT_FILE, "utf8"));
  } catch (error) {
    return { economy: [], issue: [] };
  }
}

// --peek 모드: 첫 기사의 항목 이름과 값을 앞부분만 보여 줌 (항목 이름 확인용)
function printPeek(category, items, sourceInfo) {
  console.log("\n[" + category + "] 기사 " + items.length + "개 받음. 첫 기사 모양:");
  const first = items[0];
  Object.keys(first).forEach(function (key) {
    // 값이 객체·배열이면 JSON 글자로 바꿔서 보여 줌 ([object Object] 방지)
    const raw = typeof first[key] === "object" ? JSON.stringify(first[key]) : String(first[key]);
    const value = raw.replace(/\s+/g, " ").slice(0, 60);
    console.log("  " + key + ": " + value);
  });
  console.log("  → 이 기사를 카드로 바꾸면:", JSON.stringify(toCardData(first, sourceInfo), null, 2));
}

// ms 밀리초만큼 기다리는 함수 (await sleep(4000) → 4초 쉬기)
function sleep(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

/* [3단계 핵심] 기사 하나를 Gemini에게 보내 3줄 요약 받기
   - 원문 문장을 그대로 베끼지 않게 하고(공공누리 AI 조건: 원본과 실질적으로 같은 결과물 금지),
     원문에 없는 내용을 지어내지 않게 지시함
   - 성공하면 ["줄1", "줄2", "줄3"] 배열, 실패하면 오류를 던짐 */
// [내 설명] Gemini에게 기사 제목과 본문을 보내 3줄 요약을 받는다. 한 모델이 503이나 시간 초과로 실패하면
//            목록의 다음 모델로 넘어가고, 키가 틀리면(401) 바로 멈춘다. 다 실패하면 원문 일부를 대신 쓴다.
async function summarizeWithAI(title, body, geminiKey) {
  const prompt =
    "다음은 정부 보도자료야. 대학생이 5초 안에 이해할 수 있게 한국어로 3줄 이내로 요약해 줘.\n" +
    "규칙: 한 줄은 60자 이내, 원문 문장을 그대로 베끼지 말고 쉬운 말로 바꿔 쓰기, 원문에 없는 내용은 절대 추가하지 않기, " +
    "모든 문장은 '~합니다'체로 통일하기, 날짜·숫자는 원문 그대로 쓰고 뜻(시작일·종료일·체결일 등)을 바꾸지 않기, " +
    "'첨부파일을 확인하라', '문의는 ○○과로' 같은 안내 문장은 쓰지 않기(본문이 짧으면 1~2줄이어도 됨), " +
    "번호·기호 없이 줄바꿈으로만 구분하기, 담당자 이름·전화번호는 빼기.\n\n" +
    "제목: " + title + "\n본문: " + body.slice(0, 3000); // 너무 길면 앞부분 3000자만

  // 모델마다 한 번씩 시도. 붐빔(503·429)이나 시간 초과는 잠깐 쉬고 다음 모델로 넘어감
  const attempts = GEMINI_MODELS;
  let lastError = null;

  for (let i = 0; i < attempts.length; i++) {
    const model = attempts[i];

    // 2.5 모델은 답하기 전에 길게 '생각'하는 기능이 있어 느림 → 요약에는 필요 없으니 끔
    const requestBody = { contents: [{ parts: [{ text: prompt }] }] };
    if (model.startsWith("gemini-2.5")) {
      requestBody.generationConfig = { thinkingConfig: { thinkingBudget: 0 } };
    }

    let response;
    try {
      response = await fetch(GEMINI_URL + model + ":generateContent", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": geminiKey }, // 키는 주소가 아닌 헤더로
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(20000), // 20초 안에 답이 없으면 이번 시도는 포기 (평소엔 2~5초)
      });
    } catch (error) {
      // 시간 초과·네트워크 끊김 → 다음 시도로
      lastError = new Error(model + " 응답 없음(" + error.message + ")");
      await sleep(3000);
      continue;
    }

    if (response.status === 404) { // 이 모델 이름이 없음 → 다음 시도로
      lastError = new Error(model + " 모델 없음");
      continue;
    }
    // 503(서버 붐빔)·429(요청 너무 많음) → 3초 쉬고 다음 모델로
    if (response.status === 503 || response.status === 429) {
      lastError = new Error(model + " 붐빔(" + response.status + ")");
      await sleep(3000);
      continue;
    }
    const data = await response.json();
    if (!response.ok) {
      // 400·403 같은 오류는 기다려도 안 바뀜(키·설정 문제) → 바로 포기
      throw new Error("Gemini 오류 " + response.status + ": " + ((data.error && data.error.message) || ""));
    }

    // 답을 끝까지 썼는지 확인: finishReason이 "STOP"이 아니면(글자 수 한도·안전 필터 등으로 중간에 끊김)
    // "2027년까지 유"처럼 잘린 문장이 카드에 들어가므로 → 이 답은 버리고 다음 모델로
    const candidate = data.candidates && data.candidates[0];
    if (!candidate || candidate.finishReason !== "STOP") {
      lastError = new Error(model + " 답이 중간에 끊김(" + (candidate ? candidate.finishReason : "답 없음") + ")");
      continue;
    }

    // 응답 안에서 AI가 쓴 글자 꺼내기
    // 최신 모델은 답을 여러 조각(parts)으로 나눠 보내기도 함 → 첫 조각만 읽으면 "재정경제"처럼 잘림
    // 그래서 모든 조각의 글자를 이어 붙임 (AI가 혼자 생각한 내용(thought) 조각은 제외)
    const parts = (candidate.content && candidate.content.parts) || [];
    const text = parts
      .filter(function (part) { return part.text && !part.thought; })
      .map(function (part) { return part.text; })
      .join("");
    const lines = text
      .split(/\n+/)
      // 혹시 붙은 번호·기호만 지우기: "1. ", "2) ", "- ", "• " (주의: "26년"처럼 숫자로 시작하는 내용은 지우면 안 됨)
      .map(function (line) { return line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim(); })
      .filter(function (line) { return line.length > 0; })
      // 혹시 남은 안내 문장("첨부…확인", "…로 연락/문의")은 빼기
      .filter(function (line) { return !/첨부.*(확인|참고)|(연락|문의).*(바랍니다|주시기)/.test(line); })
      // 한 번 더 안전장치: 문장이 끝나지 않은 줄(마침표·'다'로 끝나지 않음)은 잘린 것으로 보고 빼기
      .filter(function (line) { return /[.!?]$|다$/.test(line); })
      .slice(0, 3);
    if (lines.length === 0) {
      // 남은 줄이 없으면 이 답은 쓸 수 없음 → 다음 모델로
      lastError = new Error(model + " 완성된 문장이 없음");
      continue;
    }
    if (i > 0) console.log("    (" + model + " 모델로 성공)");
    return lines;
  }
  throw lastError;
}

// 저장할 카드 전체를 돌면서 AI 요약으로 바꾸기 (실패한 카드는 '원문 일부' 그대로 둠)
// 두 기사 연속으로 모든 모델이 실패하면 → 지금 AI 서버 전체가 안 되는 것이므로 나머지는 시도하지 않음
// (전기 차단기처럼 끊어서, 프로그램이 몇십 분씩 멈춰 있지 않게 함)
async function addAISummaries(news, geminiKey) {
  let failsInARow = 0;
  for (const category of ["economy", "issue"]) {
    for (const card of news[category]) {
      if (!card._body) continue; // 이번에 새로 받은 기사만 (예전 기사는 이미 처리됨)
      if (failsInARow >= 2) {
        console.log("  AI 서버가 계속 붐비거나 응답하지 않아, 나머지 기사는 원문 일부로 저장합니다. 나중에 다시 실행해 보세요.");
        return;
      }
      try {
        card.summary = await summarizeWithAI(card.title, card._body, geminiKey);
        card.summaryType = "ai"; // 화면 배지가 "AI 요약"으로 바뀜
        failsInARow = 0;
        console.log("  AI 요약 완료: " + card.title.slice(0, 25));
      } catch (error) {
        failsInARow = failsInARow + 1;
        console.log("  AI 요약 실패 → 원문 일부 유지 (" + error.message + ")");
        // 401·403은 기다려도 안 바뀌는 '키 문제' → 나머지 기사도 시도하지 않고 바로 안내
        if (/오류 (401|403)/.test(error.message)) {
          console.log("  → GEMINI_API_KEY가 올바르지 않습니다. .env의 키를 확인하거나 AI Studio에서 새 키를 만들어 넣어 주세요.");
          return;
        }
      }
      await sleep(AI_DELAY_MS);
    }
  }
}

// 전체 실행 순서를 담당하는 메인 함수
// [내 설명] 두 분야 기사를 받아 요약하고 news.json으로 저장한다. API 요청이 실패하면 예전 기사를 그대로 유지한다.
async function main() {
  const serviceKey = readEnv().DATA_GO_KR_KEY;
  if (!serviceKey) {
    console.log("인증키가 없습니다. 이 폴더에 .env 파일을 만들고 DATA_GO_KR_KEY=인증키 를 적어 주세요.");
    return; // 키가 없으면 news.json을 건드리지 않고 끝냄
  }

  const oldNews = readOldNews();
  const newNews = { updatedAt: toDateText(""), economy: [], issue: [] };
  let successCount = 0;

  for (const category of Object.keys(SOURCES)) {
    const sourceInfo = SOURCES[category];

    try {
      console.log("[" + category + "] 요청 중: " + sourceInfo.url);
      const data = await requestAPI(category, sourceInfo, serviceKey);
      const items = findItemList(data);

      if (!items) {
        throw new Error("응답에서 기사 목록을 찾지 못함: " + JSON.stringify(data).slice(0, 150));
      }

      if (PEEK_MODE) {
        printPeek(category, items, sourceInfo);
        continue; // peek 모드에서는 저장하지 않고 다음 분야로
      }

      // 제목과 링크가 둘 다 있는 기사만 남기고 MAX_ARTICLES개까지 사용
      const articles = items
        .map(function (item) {
          return toCardData(item, sourceInfo);
        })
        .filter(function (card) {
          return card.title && card.link;
        })
        .slice(0, MAX_ARTICLES);

      // AI 요약에 쓸 원문 본문을 카드에 잠깐 붙여 둠 (_body는 저장하기 직전에 지움)
      articles.forEach(function (card, index) {
        const original = items.find(function (item) {
          return cleanText(pickField(item, "title")) === card.title;
        });
        card._body = original ? cleanText(pickField(original, "summary")) : "";
      });

      if (articles.length === 0) {
        throw new Error("제목·링크를 가진 기사가 없음 → node fetch-news.js --peek 로 항목 이름 확인");
      }

      newNews[category] = articles;
      successCount = successCount + 1;
      console.log("[" + category + "] 기사 " + articles.length + "개 저장");
    } catch (error) {
      // 실패해도 멈추지 않고 예전 기사를 그대로 사용 (기획서 5장 '발표 당일 장애' 대응)
      newNews[category] = oldNews[category] || [];
      console.log("[" + category + "] 실패 → 예전 기사 유지 (" + error.message + ")");
    }
  }

  if (PEEK_MODE) return; // peek 모드는 여기서 끝 (news.json 그대로)

  // 모두 실패했다면 '마지막 업데이트' 날짜도 예전 그대로
  if (successCount === 0 && oldNews.updatedAt) {
    newNews.updatedAt = oldNews.updatedAt;
  }

  // [3단계] AI 요약 — .env에 GEMINI_API_KEY가 있을 때만
  const geminiKey = readEnv().GEMINI_API_KEY;
  if (geminiKey) {
    console.log("AI 요약 시작 (기사마다 약 4초)");
    await addAISummaries(newNews, geminiKey);
  } else {
    console.log("GEMINI_API_KEY가 없어 AI 요약은 건너뜀 (원문 일부 사용)");
  }
  // 저장 전에 임시로 붙여 둔 원문 본문(_body) 지우기 — 기사 본문은 저장하지 않음 (기획서 5장 저작권)
  ["economy", "issue"].forEach(function (category) {
    newNews[category].forEach(function (card) {
      delete card._body;
    });
  });

  // ⑤ news.json 저장 (두 칸 들여쓰기로 사람이 읽기 좋게)
  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(newNews, null, 2), "utf8");
  console.log("완료: " + OUTPUT_FILE);
}

main();
