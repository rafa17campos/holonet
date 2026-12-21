// Tasks to paste into a Claude session: holonet only looks, so what needs
// doing on a machine leaves from here as words, with the facts in them.

import type { Alert, Container } from "../../shared/types.ts";
import { getLang } from "./i18n.ts";

const es = () => getLang() === "es";
const image = (c: Container) => `${c.image}${c.tag ? `:${c.tag}` : ""}`;
const target = (c: Container) => (c.update ? (c.update.tag === "digest" ? (es() ? "imagen nueva del mismo tag" : "new image for the same tag") : c.update.tag) : "");

export function containerTask(c: Container): string {
  const crit = c.vulns?.fixableCritical ?? 0;
  const facts = es()
    ? [
        `Contenedor ${c.name} en ${c.host} (${image(c)}${c.stack ? `, stack ${c.stack}` : ""}).`,
        c.status !== "running" ? `Está ${c.status}: averigua por qué mirando sus logs.` : "",
        crit ? `Tiene ${crit} CVE crítico(s) con arreglo: mira cuáles son, si nos afectan y si la imagen nueva los quita.` : "",
        c.update ? `Hay actualización: ${target(c)}. Lee las notas de la versión por si hay cambios incompatibles.` : "",
        "Dime qué propones y espera mi OK antes de tocar nada.",
      ]
    : [
        `Container ${c.name} on ${c.host} (${image(c)}${c.stack ? `, stack ${c.stack}` : ""}).`,
        c.status !== "running" ? `It is ${c.status}: find out why from its logs.` : "",
        crit ? `It has ${crit} fixable critical CVE(s): check which ones, whether they affect us and whether the new image removes them.` : "",
        c.update ? `There is an update: ${target(c)}. Read the release notes for breaking changes.` : "",
        "Tell me what you propose and wait for my OK before changing anything.",
      ];
  return facts.filter(Boolean).join("\n");
}

export function updatesTask(list: Container[]): string {
  const lines = list.map((c) => `- ${c.host}: ${c.name} ${image(c)} → ${target(c)}`).join("\n");
  return es()
    ? `Actualizaciones de contenedores pendientes:\n${lines}\nLee las notas de cada versión, dime cuáles son seguras y cuáles no, y espera mi OK antes de tocar nada.`
    : `Pending container updates:\n${lines}\nRead the notes of each version, tell me which ones are safe, and wait for my OK before changing anything.`;
}

export function alertTask(host: string, list: Alert[]): string {
  const lines = list.map((a) => `- [${a.level}] ${a.name}${a.summary ? `: ${a.summary}` : ""}`).join("\n");
  return es()
    ? `Alertas activas en ${host}:\n${lines}\nInvestiga la causa sin cambiar nada y dime qué propones.`
    : `Alerts firing on ${host}:\n${lines}\nInvestigate the cause without changing anything and tell me what you propose.`;
}
