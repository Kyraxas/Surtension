// Surtension : parties partagées.
// Une partie = un objet durable, retrouvé grâce à son code secret. Il garde les dernières sauvegardes,
// sait qui joue en ce moment, et fait passer la coop quand deux box ne peuvent pas se joindre directement.
// Privé : il faut le code pour devenir membre, puis chaque PC a sa propre clé. Porte fermée, le code ne suffit plus.
import { DurableObject } from "cloudflare:workers";
import ESSAI from "./essai.js";

const TAILLE_MAX = 1_800_000;   // octets par sauvegarde compressée
const PARTIES_MAX = 40;         // garde-fou contre les abus
const VERROU = 75_000;          // sans nouvelles depuis ce délai, la place est libre
const MEMBRES_MAX = 12;
const HISTORIQUE = 12;          // sauvegardes gardées
const OUBLI = 400 * 86_400_000; // une partie jamais rouverte est effacée après 400 jours
const CODE = /^[A-HJ-NP-Z2-9]{16}$/;

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const erreur = (t, status) => json({ erreur: t }, status);
const court = (s, n) => String(s ?? "").replace(/[\u0000-\u001f]/g, "").slice(0, n);

async function empreinte(t) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("surtension:" + t));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    if (u.pathname === "/") return json({ service: "surtension-partage", version: 1 });
    if (u.pathname === "/echo" && req.headers.get("upgrade") === "websocket") { const [c, w] = Object.values(new WebSocketPair()); w.accept(); w.addEventListener("message", (m) => w.send(m.data)); return new Response(null, { status: 101, webSocket: c }); }
    if (u.pathname === "/essai") return new Response(ESSAI, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    const m = u.pathname.match(/^\/v1\/(creer|rejoindre|membres|porte|exclure|gerant|supprimer|etat|entrer|battement|envoyer|sauvegarde|historique|sortir|relais)$/);
    if (!m) return erreur("inconnu", 404);
    const code = (req.headers.get("x-code") ?? u.searchParams.get("code") ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!CODE.test(code)) return erreur("code", 400);
    const e = await empreinte(code);
    const cle = req.headers.get("x-membre") ?? u.searchParams.get("membre") ?? ""; if (cle.length < 16 || cle.length > 64) return erreur("membre", 403);
    if (m[1] === "creer") {
      if (req.method !== "POST") return erreur("methode", 405);
      const r = await env.PARTIES.getByName("registre").inscrire(e);
      if (!r) return erreur("plein", 507);
    }
    if (m[1] === "supprimer") req = new Request(req, { headers: { ...Object.fromEntries(req.headers), "x-empreinte": e } });
    const h = new Headers(req.headers); h.set("x-ip", req.headers.get("cf-connecting-ip") ?? ""); h.set("x-qui", await empreinte(code + cle));
    return env.PARTIES.getByName(e).fetch(new Request("https://partie/" + m[1] + u.search, { method: req.method, headers: h, body: req.body, duplex: "half" }));
  },
};

export class Partie extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS infos (k TEXT PRIMARY KEY, v TEXT)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS sauvegardes (version INTEGER PRIMARY KEY, date INTEGER, par TEXT, resume TEXT, jeu TEXT, donnees BLOB)");
    ctx.setWebSocketAutoResponse?.(new WebSocketRequestResponsePair("p", "p"));
  }

  lire(k, d = null) { const r = this.sql.exec("SELECT v FROM infos WHERE k = ?", k).toArray(); return r.length ? JSON.parse(r[0].v) : d; }
  ecrire(k, v) { if (v === null) this.sql.exec("DELETE FROM infos WHERE k = ?", k); else this.sql.exec("INSERT OR REPLACE INTO infos VALUES (?, ?)", k, JSON.stringify(v)); }

  // ---- registre (un seul objet) : nombre de parties
  async inscrire(e) {
    const l = this.lire("liste", {}); const t = Date.now();
    for (const k in l) if (t - l[k] > OUBLI) delete l[k];
    if (!(e in l) && Object.keys(l).length >= PARTIES_MAX) return false;
    l[e] = t; this.ecrire("liste", l); return true;
  }

  async rayer(e) { const l = this.lire("liste", {}); delete l[e]; this.ecrire("liste", l); }

  // ---- partie
  verrou() { const v = this.lire("verrou"); return v && Date.now() - v.vu < VERROU ? v : null; }
  derniere() { return this.sql.exec("SELECT version, date, par, resume, jeu, length(donnees) AS taille FROM sauvegardes ORDER BY version DESC LIMIT 1").toArray()[0] ?? null; }
  etat(ip) {
    const v = this.verrou(); const d = this.derniere(); const t = Date.now();
    return {
      nom: this.lire("nom"), version: d?.version ?? 0, il_y_a: d ? Math.round((t - d.date) / 1000) : -1, par: d?.par ?? "", resume: d?.resume ? JSON.parse(d.resume) : {}, jeu: d?.jeu ?? "",
      joue: v ? { nom: v.nom, joueurs: v.joueurs ?? [v.nom], net: v.net ?? "", local: v.ip && v.ip === ip ? v.local ?? "" : "", jeu: v.jeu ?? "", relais: this.hote() !== null, depuis: Math.round((t - v.depuis) / 1000) } : null,
    };
  }

  async fetch(req) {
    const u = new URL(req.url); const a = u.pathname.slice(1); const ip = req.headers.get("x-ip") ?? ""; const qui = req.headers.get("x-qui") ?? "";
    if (a === "creer") {
      if (this.lire("nom") !== null) return erreur("existe", 409);
      const o = await req.json().catch(() => ({})); this.ecrire("nom", court(o.nom, 40) || "Ferme partagée"); this.ecrire("membres", { [qui]: { nom: court(o.qui, 18), date: Date.now(), chef: true, createur: true } }); await this.ctx.storage.setAlarm(Date.now() + OUBLI); return json(this.etat(ip));
    }
    if (this.lire("nom") === null) return erreur("introuvable", 404);
    const mb = this.lire("membres", {});
    if (a === "rejoindre") {
      const o = await req.json().catch(() => ({}));
      if (!(qui in mb)) {
        if (this.lire("fermee", false)) return json({ erreur: "fermee", nom: this.lire("nom") }, 403);
        if (Object.keys(mb).length >= MEMBRES_MAX) return erreur("complet", 403);
      }
      mb[qui] = { chef: false, date: Date.now(), ...mb[qui], nom: court(o.nom, 18) }; this.ecrire("membres", mb); return json(this.etat(ip));
    }
    if (!(qui in mb)) return json({ erreur: "membre" }, 403);
    if (a === "membres") return json({ fermee: this.lire("fermee", false), chef: mb[qui].chef, membres: Object.entries(mb).map(([k, x]) => ({ id: k.slice(0, 12), nom: x.nom, chef: x.chef, createur: x.createur === true, moi: k === qui })) });
    if (a === "porte" || a === "exclure" || a === "gerant") {
      if (!mb[qui].chef) return erreur("chef", 403); // seul le créateur, ou un gérant qu'il a nommé
      const o = await req.json().catch(() => ({}));
      if (a === "porte") { this.ecrire("fermee", o.fermee === true); return json({ fermee: o.fermee === true }); }
      const k = Object.keys(mb).find((x) => x.slice(0, 12) === o.id); if (!k || k === qui) return erreur("inconnu", 404);
      if (a === "gerant") { if (mb[k].createur) return erreur("createur", 403); mb[k].chef = o.oui !== false; this.ecrire("membres", mb); return json({ ok: true }); }
      if (mb[k].createur) return erreur("createur", 403);
      delete mb[k]; this.ecrire("membres", mb); const v = this.lire("verrou"); if (v?.qui === k) { this.ecrire("verrou", null); this.fermerRelais("exclu"); }
      for (const w of this.ctx.getWebSockets("m" + k.slice(0, 12))) try { w.close(4003, "exclu"); } catch {}
      return json({ ok: true });
    }
    if (a === "supprimer") { // le créateur efface sa ferme, sauvegardes comprises
      if (req.method !== "POST" || !mb[qui].createur) return erreur("createur", 403);
      this.fermerRelais("fin"); await this.ctx.storage.deleteAll(); await this.env.PARTIES.getByName("registre").rayer(req.headers.get("x-empreinte") ?? "");
      this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS infos (k TEXT PRIMARY KEY, v TEXT)"); this.sql.exec("CREATE TABLE IF NOT EXISTS sauvegardes (version INTEGER PRIMARY KEY, date INTEGER, par TEXT, resume TEXT, jeu TEXT, donnees BLOB)");
      return json({ ok: true });
    }
    if (a === "relais") return this.brancher(req, u, qui);
    if (a === "etat") return json(this.etat(ip));
    if (a === "historique") return json(this.sql.exec("SELECT version, date, par, resume FROM sauvegardes ORDER BY version DESC").toArray().map((r) => ({ ...r, resume: JSON.parse(r.resume) })));
    if (a === "sauvegarde") {
      const n = Number(u.searchParams.get("version") ?? 0); const r = (n ? this.sql.exec("SELECT version, donnees FROM sauvegardes WHERE version = ?", n) : this.sql.exec("SELECT version, donnees FROM sauvegardes ORDER BY version DESC LIMIT 1")).toArray()[0];
      return r ? new Response(r.donnees, { headers: { "content-type": "application/octet-stream", "x-version": String(r.version), "cache-control": "no-store" } }) : erreur("vide", 404);
    }
    if (req.method !== "POST") return erreur("methode", 405);
    if (a === "envoyer") return this.envoyer(req, ip);
    const o = await req.json().catch(() => ({}));
    if (a === "entrer") {
      // le premier arrivé prend la main ; les suivants apprennent où le rejoindre
      const v = this.verrou();
      if (v && v.qui !== qui) return json({ place: false, ...this.etat(ip) });
      const jeton = v ? v.jeton : crypto.randomUUID();
      this.ecrire("verrou", { jeton, qui, nom: court(o.nom, 18), jeu: court(o.jeu, 12), joueurs: [court(o.nom, 18)], ip, vu: Date.now(), depuis: v?.depuis ?? Date.now() });
      await this.ctx.storage.setAlarm(Date.now() + OUBLI); return json({ place: true, jeton, ...this.etat(ip) });
    }
    const v = this.lire("verrou");
    if (!v || v.jeton !== o.jeton) return erreur("perdu", 409); // quelqu'un d'autre a repris la main
    if (a === "battement") {
      this.ecrire("verrou", { ...v, vu: Date.now(), ip, net: court(o.net, 12), local: court(o.local, 12), joueurs: (Array.isArray(o.joueurs) ? o.joueurs : [v.nom]).slice(0, 4).map((x) => court(x, 18)) }); return json({ ok: true });
    }
    if (a === "sortir") { this.ecrire("verrou", null); this.fermerRelais("fin"); return json({ ok: true }); }
    return erreur("inconnu", 404);
  }

  async envoyer(req, ip) {
    const v = this.lire("verrou"); if (!v || v.jeton !== req.headers.get("x-jeton")) return erreur("perdu", 409);
    if (Number(req.headers.get("content-length") ?? 0) > TAILLE_MAX) return erreur("trop lourd", 413);
    const b = await req.arrayBuffer(); if (b.byteLength < 8 || b.byteLength > TAILLE_MAX) return erreur("taille", 413);
    const d = this.derniere(); const base = Number(req.headers.get("x-base") ?? -1);
    if (base !== (d?.version ?? 0)) return json({ erreur: "decalage", version: d?.version ?? 0 }, 409);
    let resume = "{}"; try { resume = JSON.stringify(JSON.parse(decodeURIComponent(req.headers.get("x-resume") ?? "%7B%7D"))).slice(0, 400); JSON.parse(resume); } catch { resume = "{}"; }
    const n = base + 1; this.sql.exec("INSERT INTO sauvegardes VALUES (?, ?, ?, ?, ?, ?)", n, Date.now(), v.nom, resume, court(req.headers.get("x-jeu"), 12), b);
    // on garde les plus récentes, et une par tranche de trois heures parmi les anciennes
    const l = this.sql.exec("SELECT version, date FROM sauvegardes ORDER BY version DESC").toArray(); const vues = new Set(); let gardees = 0;
    l.forEach((r, i) => { const h = Math.floor(r.date / 10_800_000); if (i < 4 || (!vues.has(h) && gardees < HISTORIQUE)) { vues.add(h); gardees++; } else this.sql.exec("DELETE FROM sauvegardes WHERE version = ?", r.version); });
    this.ecrire("verrou", { ...v, vu: Date.now(), ip }); return json({ version: n });
  }

  async alarm() { this.fermerRelais("fin"); await this.ctx.storage.deleteAll(); }

  // ---- relais : l'hôte et les invités parlent à travers ce serveur
  // vers un invité ou de sa part : 4 octets (numéro) puis les données. L'hôte, numéro 1, envoie en une fois
  // plusieurs lots : numéro (4), longueur (4), données ; le numéro 0 veut dire « à tous ».
  hote() { return this.ctx.getWebSockets("hote")[0] ?? null; }
  brancher(req, u, qui) {
    if (req.headers.get("upgrade") !== "websocket") return erreur("websocket", 426);
    const [client, serveur] = Object.values(new WebSocketPair()); const v = this.lire("verrou");
    if (u.searchParams.get("role") === "hote") {
      if (!v || v.jeton !== (req.headers.get("x-jeton") ?? u.searchParams.get("jeton"))) return erreur("perdu", 409);
      this.fermerRelais("remplacé"); this.ctx.acceptWebSocket(serveur, ["hote"]); serveur.serializeAttachment({ id: 1 });
    } else {
      const h = this.hote(); if (!h) return erreur("pas d'hôte", 409);
      if (this.ctx.getWebSockets("invite").length >= 6) return erreur("plein", 429);
      const id = 2 + Math.floor(Math.random() * 2_000_000_000); this.ctx.acceptWebSocket(serveur, ["invite", String(id), "m" + qui.slice(0, 12)]); serveur.serializeAttachment({ id });
      serveur.send(JSON.stringify({ id })); h.send(JSON.stringify({ entre: id }));
    }
    return new Response(null, { status: 101, webSocket: client });
  }
  webSocketMessage(ws, m) {
    if (typeof m === "string" || m.byteLength < 5 || m.byteLength > 900_000) return;
    const { id } = ws.deserializeAttachment(); const d = new DataView(m);
    if (id !== 1) { d.setInt32(0, id, true); try { this.hote()?.send(m); } catch {} return; }
    for (let o = 0; o + 8 <= m.byteLength; ) {
      const a = d.getInt32(o, true); const n = d.getUint32(o + 4, true); o += 8; if (o + n > m.byteLength) return;
      const b = new Uint8Array(4 + n); new DataView(b.buffer).setInt32(0, 1, true); b.set(new Uint8Array(m, o, n), 4); o += n;
      for (const w of a === 0 ? this.ctx.getWebSockets("invite") : this.ctx.getWebSockets(String(a))) try { w.send(b); } catch {}
    }
  }
  webSocketClose(ws, c) {
    const { id } = ws.deserializeAttachment() ?? {}; try { ws.close(c === 1005 || c === 1006 ? 1000 : c); } catch {}
    if (id === 1) { const v = this.lire("verrou"); if (v) this.ecrire("verrou", { ...v, vu: Math.min(v.vu, Date.now() - VERROU + 22_000) }); for (const w of this.ctx.getWebSockets("invite")) try { w.close(4001, "hote parti"); } catch {} } else try { this.hote()?.send(JSON.stringify({ sort: id })); } catch {}
  }
  webSocketError(ws) { this.webSocketClose(ws, 1000); }
  fermerRelais(t) { for (const w of this.ctx.getWebSockets()) try { w.close(4000, t); } catch {} }
}
