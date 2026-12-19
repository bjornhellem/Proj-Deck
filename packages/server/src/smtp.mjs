// A small SMTP client (Node built-ins only) for sending sign-in codes.
// SMTP_URL: smtps://user:pass@host:465 (TLS from the start) or smtp://user:pass@host:587
// (upgrades with STARTTLS when the server offers it). Authenticates with AUTH PLAIN.
import net from "node:net";
import tls from "node:tls";
import os from "node:os";

export async function sendMail(smtpUrl, { from, to, subject, text }) {
  const u = new URL(smtpUrl);
  const secure = u.protocol === "smtps:";
  const port = Number(u.port) || (secure ? 465 : 587);
  const host = u.hostname;
  let socket = secure ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
  socket.setTimeout(20000);
  let buffer = "";
  let waiting = null;
  const onData = (d) => {
    buffer += d.toString("utf8");
    // A reply is complete at a line "ddd text" (not "ddd-text").
    const m = /(?:^|\r\n)(\d{3}) [^\r\n]*\r\n$/.exec(buffer);
    if (m && waiting) {
      const reply = { code: Number(m[1]), text: buffer };
      buffer = "";
      const w = waiting;
      waiting = null;
      w.resolve(reply);
    }
  };
  const attach = (s) => {
    s.on("data", onData);
    s.on("error", (e) => waiting?.reject(e));
    s.on("timeout", () => waiting?.reject(new Error("SMTP timeout")));
  };
  attach(socket);
  const read = () => new Promise((resolve, reject) => (waiting = { resolve, reject }));
  const cmd = async (line, expect) => {
    const p = read();
    if (line !== null) socket.write(line + "\r\n");
    const r = await p;
    if (!expect.includes(r.code)) throw new Error(`SMTP ${line?.split(" ")[0] ?? "greeting"} failed: ${r.text.trim()}`);
    return r;
  };
  try {
    await cmd(null, [220]);
    const name = os.hostname() || "localhost";
    let ehlo = await cmd(`EHLO ${name}`, [250]);
    if (!secure && /STARTTLS/i.test(ehlo.text)) {
      await cmd("STARTTLS", [220]);
      socket.removeListener("data", onData);
      socket = tls.connect({ socket, servername: host });
      attach(socket);
      await new Promise((resolve, reject) => (socket.once("secureConnect", resolve), socket.once("error", reject)));
      ehlo = await cmd(`EHLO ${name}`, [250]);
    }
    if (u.username) {
      const auth = Buffer.from(`\0${decodeURIComponent(u.username)}\0${decodeURIComponent(u.password)}`).toString("base64");
      await cmd(`AUTH PLAIN ${auth}`, [235]);
    }
    const addr = (s) => /<([^>]+)>/.exec(s)?.[1] ?? s;
    await cmd(`MAIL FROM:<${addr(from)}>`, [250]);
    await cmd(`RCPT TO:<${addr(to)}>`, [250, 251]);
    await cmd("DATA", [354]);
    const headers = [
      `From: ${from}`,
      `To: ${to}`,
      `Subject: =?UTF-8?B?${Buffer.from(subject).toString("base64")}?=`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: <${Date.now()}.${Math.random().toString(36).slice(2)}@${host}>`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: 8bit",
    ];
    // Dot-stuffing: a line starting with "." gets another.
    const body = text.replace(/\r?\n/g, "\r\n").replace(/^\./gm, "..");
    await cmd(`${headers.join("\r\n")}\r\n\r\n${body}\r\n.`, [250]);
    await cmd("QUIT", [221]).catch(() => {});
  } finally {
    socket.end();
  }
}
