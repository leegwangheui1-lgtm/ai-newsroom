/* =========================================================
   AI 3줄 뉴스룸 — news.json을 읽어 뉴스 카드를 그리는 코드
   (홈·경제 정책·창업·중소기업 3개 페이지가 이 파일 하나를 함께 씀)

   흐름: ① 어떤 페이지인지 확인 → ② news.json 읽기
         → ③ 이 페이지에 맞는 기사 고르기 → ④ 카드로 그리기
   ========================================================= */

// 카테고리 영어 이름 → 화면에 보여 줄 한국어 이름
const CATEGORY_NAMES = {
  economy: "경제 정책",
  issue: "창업·중소기업",
};

/* ① 지금 어떤 페이지인지 확인
   각 HTML의 <body data-page="..."> 값을 읽음
   → "home"(홈), "economy"(경제 정책), "issue"(창업·중소기업) 중 하나 */
const currentPage = document.body.dataset.page;

// 카드를 넣을 상자와 '마지막 업데이트' 글자를 미리 찾아 둠
const cardList = document.getElementById("card-list");
const updatedText = document.getElementById("updated");

/* =========================================================
   [공감 버튼] Firebase Firestore에 카드별 공감 수를 저장
   - Firebase SDK를 설치하지 않고, fetch로 Firestore REST API에 직접 요청
   - 아래 두 값은 Firebase 콘솔 → 프로젝트 설정에서 복사 (비워 두면 공감 버튼이 안 보임)
   - 이 값들은 브라우저에 보여도 괜찮음: 누가 무엇을 할 수 있는지는
     Firestore '보안 규칙'이 정함 (공감 수를 +1 하는 것만 허용)
   ========================================================= */
const FIREBASE_PROJECT_ID = "webpro-4904a"; // 예: "ai-newsroom-12345"
const FIREBASE_API_KEY = "AIzaSyAz4bpRupnsHwXk_exfEFmIzLACSr2-ZXQ";    // 예: "AIza..."로 시작하는 웹 API 키

const FIRESTORE_DOCS =
  "https://firestore.googleapis.com/v1/projects/" + FIREBASE_PROJECT_ID + "/databases/(default)/documents";
const LIKE_ENABLED = FIREBASE_PROJECT_ID !== "" && FIREBASE_API_KEY !== "";
let likeCounts = {}; // { 기사ID: 공감 수 } — 페이지를 열 때 한 번에 읽어 둠

// 기사마다 고유한 ID 만들기: 원문 링크(주소)를 짧은 숫자·문자로 바꿈(해시)
// 같은 링크 → 항상 같은 ID, 다른 링크 → 거의 항상 다른 ID
function likeIdFor(link) {
  let hash = 5381;
  for (let i = 0; i < link.length; i++) {
    hash = (hash * 33 + link.charCodeAt(i)) >>> 0; // >>> 0 : 항상 0 이상의 정수로 유지
  }
  return "a" + hash.toString(36);
}

// 모든 공감 수를 한 번에 읽기 (likes 모음의 문서 목록 가져오기)
// [내 설명] 파이어베이스(Firestore)에서 기사별 공감 수를 한 번에 불러온다.
async function loadLikeCounts() {
  if (!LIKE_ENABLED) return;
  try {
    const response = await fetch(FIRESTORE_DOCS + "/likes?pageSize=300&key=" + FIREBASE_API_KEY);
    if (!response.ok) throw new Error("공감 수 읽기 실패 " + response.status);
    const data = await response.json();
    (data.documents || []).forEach(function (doc) {
      const id = doc.name.split("/").pop();                   // ".../likes/a1b2c3" → "a1b2c3"
      likeCounts[id] = Number(doc.fields.count.integerValue); // Firestore는 숫자를 글자로 보냄 → 숫자로
    });
  } catch (error) {
    console.error(error); // 공감 수를 못 읽어도 뉴스 카드는 그대로 보여 줌
  }
}

// 공감 수를 서버에서 +1 하기 (increment: 동시에 여러 명이 눌러도 숫자가 꼬이지 않음)
// [내 설명] 공감 버튼을 누르면 Firestore에 '이 기사 공감 +1'을 보낸다. 누적된 숫자는 Firestore에 저장된다.
async function sendLike(id) {
  const response = await fetch(FIRESTORE_DOCS + ":commit?key=" + FIREBASE_API_KEY, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      writes: [{
        transform: {
          document: "projects/" + FIREBASE_PROJECT_ID + "/databases/(default)/documents/likes/" + id,
          fieldTransforms: [{ fieldPath: "count", increment: { integerValue: "1" } }],
        },
      }],
    }),
  });
  if (!response.ok) throw new Error("공감 저장 실패 " + response.status);
}

// 이 브라우저에서 이미 공감했는지 기억하기 (localStorage = 브라우저 안의 작은 저장소)
// 한계: 다른 브라우저·시크릿 창에서는 또 누를 수 있음 → 작동 원리 페이지에 적어 둠
// [내 설명] 누적 숫자는 Firestore에 있고, localStorage에는 '이 브라우저에서 이 기사에 이미 공감했다'는 표시만 기억한다.
//            그래서 같은 브라우저에서는 공감을 두 번 누를 수 없다.
function hasLiked(id) {
  try { return localStorage.getItem("liked-" + id) === "1"; } catch (e) { return false; }
}
function rememberLiked(id) {
  try { localStorage.setItem("liked-" + id, "1"); } catch (e) { /* 저장 못 해도 괜찮음 */ }
}

// 카드에 넣을 공감 버튼 만들기
function createLikeButton(article) {
  const id = likeIdFor(article.link);
  const button = document.createElement("button");
  button.type = "button";
  button.className = "like-btn";

  // 버튼 글자를 지금 상태에 맞게 다시 쓰는 함수
  function render() {
    const liked = hasLiked(id);
    button.textContent = (liked ? "♥ 공감 " : "♡ 공감 ") + (likeCounts[id] || 0);
    button.classList.toggle("liked", liked);
    button.setAttribute("aria-pressed", liked ? "true" : "false");
  }
  render();

  button.addEventListener("click", async function () {
    if (hasLiked(id) || button.disabled) return; // 이미 공감했으면 아무것도 안 함
    // 먼저 화면 숫자를 올리고(빠른 반응), 서버 저장이 실패하면 되돌림
    likeCounts[id] = (likeCounts[id] || 0) + 1;
    rememberLiked(id);
    render();
    button.disabled = true;
    try {
      await sendLike(id);
    } catch (error) {
      console.error(error);
      likeCounts[id] = likeCounts[id] - 1;
      try { localStorage.removeItem("liked-" + id); } catch (e) {}
      render();
      button.textContent = "저장 실패, 다시 눌러 주세요";
    }
    button.disabled = false;
  });

  return button;
}

/* ② news.json 읽기
   fetch는 파일을 '요청'하고 바로 다음 줄로 넘어가는 비동기 함수라서,
   await로 "응답이 올 때까지 기다려"라고 알려 줌 */
// [내 설명] 공공데이터 API를 직접 부르지 않고, 내가 미리 API로 받아서 만들어 올려 둔 news.json을 읽어 와
//            기사 목록(경제 정책, 창업·중소기업)을 돌려준다.
async function loadNews() {
  const response = await fetch("news.json");

  // 파일이 없거나(404) 읽기에 실패하면 일부러 오류를 내서 catch로 보냄
  if (!response.ok) {
    throw new Error("news.json 응답 오류: " + response.status);
  }

  // 받은 글자(JSON 문자열)를 자바스크립트 객체로 바꿔서 돌려줌
  return response.json();
}

// 날짜 "2026-12-06" → "12/06" 으로 짧게 바꾸는 함수
function formatDate(dateText) {
  const parts = dateText.split("-"); // ["2026", "12", "06"]
  return parts[1] + "/" + parts[2];
}

/* ④ 기사 1개(article)를 받아서 카드 1장(<article> 태그)을 만드는 함수
   innerHTML 대신 createElement + textContent를 쓰는 이유:
   2단계부터는 API로 받은 바깥 글자가 들어오는데,
   textContent는 그 안에 <script> 같은 태그가 섞여 있어도
   '글자'로만 보여 주기 때문에 더 안전함 */
// [내 설명] 기사 하나를 받아 카드를 만든다. 카드에는 분야, 제목, 요약(AI 요약 / 원문 일부 표시), 출처·날짜,
//            원문 보기 버튼과 공감 버튼이 들어간다.
function createCard(article, categoryKey) {
  // 카드 전체 틀
  const card = document.createElement("article");
  card.className = "card";

  // 홈 화면에서만 "경제 정책 / 창업·중소기업" 꼬리표를 붙여 어느 분야 기사인지 알려 줌
  if (categoryKey) {
    const category = document.createElement("span");
    category.className = "card-category";
    category.textContent = CATEGORY_NAMES[categoryKey];
    card.appendChild(category);
  }

  // 기사 제목
  const title = document.createElement("h3");
  title.className = "card-title";
  title.textContent = article.title;
  card.appendChild(title);

  // 요약 종류 표시
  // summaryType이 "ai"면 "AI 요약"(틀릴 수 있다는 경고 의미),
  // 아니면 원문(보도자료) 앞부분을 그대로 자른 것이므로 "원문 일부"라고 정직하게 표시
  const badge = document.createElement("span");
  badge.className = "ai-badge";
  badge.textContent = article.summaryType === "ai" ? "AI 요약" : "원문 일부";
  card.appendChild(badge);

  // 3줄 요약: 요약 배열을 하나씩 돌면서 <li>를 만들어 <ul>에 넣음
  const summaryList = document.createElement("ul");
  summaryList.className = "card-summary";
  article.summary.forEach(function (line) {
    const item = document.createElement("li");
    item.textContent = line;
    summaryList.appendChild(item);
  });
  card.appendChild(summaryList);

  // 출처 · 날짜
  const meta = document.createElement("p");
  meta.className = "card-meta";
  meta.textContent = article.source + " · " + formatDate(article.date);
  card.appendChild(meta);

  // [원문 보기] 버튼: target="_blank"로 새 창에서 열기
  // rel="noopener noreferrer"는 새 창이 원래 창을 건드리지 못하게 막는 보안 설정
  const link = document.createElement("a");
  link.className = "card-link";
  link.href = article.link;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = "원문 보기";
  // [원문 보기]와 [공감]을 한 줄에 나란히 놓을 상자
  const actions = document.createElement("div");
  actions.className = "card-actions";
  actions.appendChild(link);
  if (LIKE_ENABLED) {
    actions.appendChild(createLikeButton(article));
  }
  card.appendChild(actions);

  return card; // 완성된 카드를 돌려줌
}

// 데이터를 못 읽었을 때 카드 자리에 안내 문구를 보여 주는 함수
function showError(message) {
  cardList.innerHTML = ""; // 혹시 남아 있는 내용 비우기
  const box = document.createElement("p");
  box.className = "notice";
  box.textContent = message;
  cardList.appendChild(box);
}

/* 전체 실행 순서를 담당하는 메인 함수
   try 안에서 오류가 나면 → catch로 넘어가서 안내 문구를 보여 줌
   (기획서 5장 '발표 당일 장애' 대응: 화면이 하얗게 비지 않도록) */
// [내 설명] 페이지가 열리면 news.json과 공감 수를 동시에(Promise.all) 받고, 둘 다 받은 후에 카드를 화면에 펼친다.
async function main() {
  try {
    // 뉴스와 공감 수를 동시에 읽기 시작해서, 둘 다 끝날 때까지 기다림 (따로 기다리는 것보다 빠름)
    const results = await Promise.all([loadNews(), loadLikeCounts()]);
    const news = results[0];

    // 마지막 업데이트 날짜 표시
    updatedText.textContent = "마지막 업데이트: " + formatDate(news.updatedAt);

    // ③ 이 페이지에 보여 줄 기사 고르기
    if (currentPage === "home") {
      // 홈: 경제 정책·창업·중소기업 목록에서 맨 앞(0번) 기사 하나씩 = 오늘의 3줄 브리핑
      cardList.appendChild(createCard(news.economy[0], "economy"));
      cardList.appendChild(createCard(news.issue[0], "issue"));
    } else {
      // 경제 정책·창업·중소기업: news["economy"] 또는 news["issue"] 목록을 통째로 사용
      // → 같은 코드로 두 페이지를 모두 그릴 수 있는 이유
      const articles = news[currentPage];

      if (articles.length === 0) {
        showError("아직 이 분야의 기사가 없습니다.");
        return;
      }

      // 기사 개수만큼 반복해서 카드를 만들어 붙임
      articles.forEach(function (article) {
        cardList.appendChild(createCard(article));
      });
    }
  } catch (error) {
    console.error(error); // 개발자 도구(F12) 콘솔에 진짜 오류 내용 남기기
    showError(
      "뉴스를 불러오지 못했습니다. HTML 파일을 더블클릭해서 열면 브라우저 보안 때문에 " +
        "news.json을 읽을 수 없어요. VS Code의 Live Server로 열어 주세요."
    );
  }
}

main(); // 페이지가 열리면 바로 실행
