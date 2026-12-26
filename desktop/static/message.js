// Shows one line from the main process (?text=...&retry=1&busy=1).
const q = new URLSearchParams(location.search);
document.getElementById("text").textContent = q.get("text") || "";
document.getElementById("spin").hidden = q.get("busy") !== "1";
const retry = document.getElementById("retry");
if (q.get("retry") === "1") {
  retry.hidden = false;
  window.livepadApp.strings().then((s) => (retry.textContent = s.retry));
  retry.onclick = () => window.livepadApp.retry();
}
