// Round 5 (C): the QR button in the top bar and its panel. The panel reads GET /api/pair once a second while
// it is open: a code that ran out is replaced in place, and a phone that joins closes it.
import { PairWatch, spaced, type PairInfo } from "../logic/pair.js";
import { tokenNow } from "../logic/token.js";
import { strings } from "../strings.js";
import { h, iconButton, popoverAbove, toast } from "./kit.js";

export function pairButton(token: string | null): HTMLButtonElement {
  const button = iconButton("qr_code", strings.pair.button, { id: "pair", "aria-haspopup": "dialog" });
  let close: (() => void) | null = null;
  button.onclick = () => {
    // a browser with no key has no code to show: the pair page gives it one
    if (!token) return location.assign("/pair");
    if (close) return close();
    close = openPanel(button, token, () => (close = null));
  };
  return button;
}

function openPanel(anchor: HTMLElement, token: string, onClose: () => void): () => void {
  const qr = h("div", { class: "pair-qr", role: "img", "aria-label": strings.pair.qr });
  const line = h("p", {}, strings.pair.scan);
  const code = h("p", { class: "pair-code" });
  const trouble = h("button", { type: "button", class: "pair-trouble" }, strings.pair.trouble);
  const address = h("p", { class: "pair-address", hidden: "" });
  trouble.onclick = () => {
    trouble.hidden = true;
    address.hidden = false;
  };
  const box = h("div", { class: "pair-panel" });
  box.append(qr, line, code, trouble, address);

  const watch = new PairWatch();
  let drawn = "";
  const show = (p: PairInfo) => {
    if (p.qr !== drawn) qr.innerHTML = drawn = p.qr; // an SVG this app's own server made
    const [a, b] = spaced(p.code);
    code.replaceChildren(h("span", {}, a), h("span", {}, b));
    code.classList.toggle("waiting", p.waitS > 0);
    line.textContent = p.waitS > 0 ? strings.pair.wait(p.waitS) : strings.pair.scan;
    address.textContent = strings.pair.address(p.address);
  };
  const look = async () => {
    try {
      const r = await fetch("/api/pair", { headers: { authorization: `Bearer ${tokenNow(token)}` } });
      if (!r.ok) throw new Error(String(r.status));
      const p = (await r.json()) as PairInfo;
      if (!box.isConnected) return;
      if (watch.joined(p.phones)) {
        shut();
        toast(strings.pair.done);
        return;
      }
      show(p);
    } catch {
      line.textContent = strings.pair.away;
    }
  };
  const timer = setInterval(() => void look(), 1000);
  const shut = popoverAbove(anchor, box, () => {
    clearInterval(timer);
    onClose();
  });
  void look();
  return shut;
}
