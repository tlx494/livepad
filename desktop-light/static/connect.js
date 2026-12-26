// Connect to another computer: host and code, or a pasted pairing link.
const $ = (id) => document.getElementById(id);
const app = window.livepadApp;
app.strings().then((s) => {
  $("l-link").textContent = s.connectLink;
  $("h-link").textContent = s.connectLinkHint;
  $("l-host").textContent = s.connectHost;
  $("h-host").textContent = s.connectHostHint;
  $("l-token").textContent = s.connectToken;
  $("h-token").textContent = s.connectCodeHint;
  $("go").textContent = s.connectGo;
  $("cancel").textContent = s.connectCancel;
  $("link").addEventListener("input", async () => {
    const v = $("link").value.trim();
    if (!v) return ($("err").textContent = "");
    const p = await app.parseLink(v);
    if (p) {
      $("host").value = p.host;
      $("token").value = p.token;
      $("err").textContent = "";
    } else $("err").textContent = s.connectBadLink;
  });
  $("go").onclick = async () => {
    const host = $("host").value.trim();
    const token = $("token").value.trim();
    if (!host || !token) return ($("err").textContent = s.connectMissing);
    const r = await app.connect(host, token);
    if (!r.ok) $("err").textContent = r.error || "";
  };
  $("cancel").onclick = () => app.cancel();
});
