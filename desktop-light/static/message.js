// Shows one line from the shell (?text=...&retry=1&busy=1&other=1).
const q = new URLSearchParams(location.search);
const app = window.livepadApp;
document.getElementById("text").textContent = q.get("text") || "";
document.getElementById("spin").hidden = q.get("busy") !== "1";
const words = app.strings();
function offer(id, name, word, act) {
  if (q.get(name) !== "1") return;
  const b = document.getElementById(id);
  b.hidden = false;
  words.then((s) => (b.textContent = s[word]));
  b.onclick = act;
}
offer("retry", "retry", "retry", () => app.retry());
offer("other", "other", "connectOther", () => app.connectOther());
