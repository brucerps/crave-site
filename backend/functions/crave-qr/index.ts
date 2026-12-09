// Public QR image for a Crave booking / ticket / voucher / offer / membership, used in WhatsApp and email.
// GET /crave-qr?c=TB-AB12CD&s=SECRET  ->  PNG of "CRAVE|TB-AB12CD|SECRET" (the scanner checks both parts).
// GET /crave-qr?table=T7&k=KEY  ->  PNG of the table's QR-menu link (for printing table stands).
import QRCode from "npm:qrcode@1.5.4";

const SITE = Deno.env.get("CRAVE_SITE") ?? "https://brucerps.github.io/crave-site/";

Deno.serve(async (req) => {
  const u = new URL(req.url).searchParams;
  let text: string;
  const table = (u.get("table") ?? "").toUpperCase(), k = u.get("k") ?? "";
  if (table) {
    if (!/^[A-Z0-9]{1,4}$/.test(table) || !/^[a-z0-9]{6,16}$/.test(k)) return new Response("bad table", { status: 400 });
    text = `${SITE}?t=${table}&k=${k}#menu`;
  } else {
    const c = (u.get("c") ?? "").toUpperCase(), s = (u.get("s") ?? "").toUpperCase();
    if (!/^(TB|PS|CM|CV|OF)-[A-Z0-9]{4,10}$/.test(c) || (s && !/^[A-Z0-9]{4,16}$/.test(s))) return new Response("bad code", { status: 400 });
    text = "CRAVE|" + c + (s ? "|" + s : "");
  }
  const png: Uint8Array = await QRCode.toBuffer(text, {
    type: "png", width: 800, margin: 3, errorCorrectionLevel: "M",
    color: { dark: "#0b0a09", light: "#ffffff" },
  });
  return new Response(png, {
    headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" },
  });
});
