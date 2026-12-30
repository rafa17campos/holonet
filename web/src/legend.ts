// The legend: what every place, unit and mark on the map means, with the real sprites.
// Ordered by usefulness: pilots (what needs you) first, then threats, marks, units, places.

import type { Faction } from "../../shared/types.ts";
import { eyeArt, gateArt, lampArt, lanIconArt, RACK, TANK, rackArt, tankArt } from "./art.ts";
import { getLang, tFaction, whoIsAt } from "./i18n.ts";
import { planet, sprite, type SpriteName, type Variant } from "./sprites.ts";

type Row = [visual: string, text: string];

const canvasImg = (c: HTMLCanvasElement, scale: number) =>
  `<img class="px" src="${c.toDataURL()}" width="${Math.round(c.width * scale)}" height="${Math.round(c.height * scale)}" alt="">`;
const img = (name: SpriteName, variant: Variant = "normal", scale = 3) => canvasImg(sprite(name, variant), scale);
/** A sprite with its blinking red outline under it, as criticals to deal with are drawn. */
const critImg = (name: SpriteName, scale = 3) => {
  const outline = sprite(name, "crit");
  const body = sprite(name);
  return `<span class="stack" style="width:${outline.width * scale}px;height:${outline.height * scale}px">${canvasImg(outline, scale)}<img class="px" src="${body.toDataURL()}" width="${body.width * scale}" height="${body.height * scale}" style="left:${scale}px;top:${scale}px" alt=""></span>`;
};
/** A tank of `h` cells, half full. */
const halfTank = (h: number) => {
  const c = document.createElement("canvas");
  c.width = TANK.w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  ctx.drawImage(tankArt(h, true), 0, 0);
  ctx.fillStyle = "#3fcf6e";
  ctx.fillRect(TANK.glass.x, h / 2, TANK.glass.w, h / 2 - 5);
  return c;
};
/** A rack with half of its barrels. */
const halfRack = (shelf: number) => {
  const { inner, shelves } = RACK;
  const c = document.createElement("canvas");
  const art = rackArt(shelf, true);
  c.width = art.width;
  c.height = art.height;
  const ctx = c.getContext("2d")!;
  ctx.drawImage(art, 0, 0);
  ctx.fillStyle = "#3fcf6e";
  for (let n = shelves / 2; n < shelves; n++) ctx.fillRect(inner.x + 1, inner.y + n * shelf, inner.w - 2, shelf - 1);
  return c;
};
const swatch = (css: string) => `<span class="sw" style="${css}"></span>`;
const rc = (cls: string) => `<span class="rc ${cls}">RC</span>`;
const bar = (v: number, cls: string) => `<span class="lg-bar"><i class="${cls}" style="--v:${v}"></i></span>`;
const chip = (color: string) => swatch(`background:${color};width:9px;height:9px`);
const touch = () => window.matchMedia("(pointer: coarse)").matches;

const FACTIONS: [Faction, SpriteName][] = [
  ["protocol", "protocol"],
  ["astromech", "astromech"],
  ["probe", "probe"],
  ["trooper", "trooper"],
  ["hunter", "hunter"],
  ["bb8", "bb8"],
  ["jawa", "jawa"],
];

function text() {
  const planetImg = canvasImg(planet("naboo", 12), 2);
  const gateImg = canvasImg(gateArt(0, false), 1.2);
  const tankImg = canvasImg(halfTank(22), 2);
  const rackImg = canvasImg(halfRack(3), 1.5);
  const eyeImg = canvasImg(eyeArt(2), 1.6);
  const lamps = ["#5cff8a", "#ffb02e", "#ef3b30"].map((c) => canvasImg(lampArt(c), 3)).join(" ");
  const lanIcons = ["router", "nas", "tv", "phone", "iot"].map((k) => canvasImg(lanIconArt(k, true), 2)).join("");
  /** The machine you put in a place, as code, or a dash. */
  const at = (place: Parameters<typeof whoIsAt>[0]) => {
    const id = whoIsAt(place);
    return id ? `<code>${id}</code>` : "—";
  };
  return {
    es: {
      title: "Leyenda",
      close: "Cerrar",
      places: "Lugares",
      placeRows: [
        [img("skywalker", "normal", 2), `<b>Base Jedi</b>: sus muros son ${at("base")}; lo que hay dentro corre dentro de él (el puente suele ser una VM suya).`],
        [img("solo", "normal", 2), `<b>Puente de mando</b>: ${at("bridge")}, junto a la mesa holográfica. Pilotos y droides de la sala = lo que corre ahí.`],
        [eyeImg, `<b>Sala del ordenador</b>: ${at("computer")}, una caja aparte (el NAS, por ejemplo).`],
        [img("chewie", "normal", 2), `<b>Hangar</b>: la nave ${at("hangar")} con ${at("copilot")} de copiloto. Las barras del motor se encienden con la carga de CPU/GPU.`],
        [img("grogu", "normal", 2), `<b>Cápsula</b>: ${at("pod")}, un portátil que va y viene; flota fuera de casa. Se ilumina con sesiones; sus pilotos (y los de máquinas sin sitio) salen a su lado.`],
        [planetImg, `<b>Planetas</b>: máquinas lejanas, ${at("planet1")} y ${at("planet2")}. Gris y «CAÍDO» si no responden.`],
        [gateImg, "<b>Puerta al Borde Exterior</b>: internet. Pulsa para ver las webs."],
        [lamps, "Una baliza por web pública: verde bien, naranja bloqueada, roja caída (parpadea)."],
        [lanIcons, "<b>Radar · red de casa</b>: cada equipo de la red con el icono de lo que es (router, NAS, tele, móvil, domótica…). Gris = no visto ahora; marca dorada = equipo nuevo."],
        [swatch("background:repeating-linear-gradient(90deg,#7fe3ff 0 6px,transparent 6px 12px);height:3px;margin-top:9px"), "<b>Rutas hiperespaciales</b>: de casa a los planetas. Rojas si el planeta no responde."],
      ] as Row[],
      units: "Droides = contenedores",
      unitText: {
        protocol: "apps que usas (immich, jellyfin, home assistant…)",
        astromech: "datos: bases de datos, cachés, sincronización",
        probe: "monitorización (prometheus, grafana, alloy, exporters…)",
        trooper: "puertas: proxies, túneles, CrowdSec",
        hunter: "scrapers y descargas",
        bb8: "Hermes",
        jawa: "sin clasificar (ninguna regla lo reconoce)",
      } as Record<Faction, string>,
      marks: "Marcas en los droides",
      markRows: [
        [swatch("background:rgba(127,227,255,.15);border-left:3px solid #7fe3ff"), "<b>Ficha</b>: tiene algo pendiente y dice qué. Los que están bien van en formación, por tipo."],
        [critImg("protocol"), "Contorno rojo parpadeante: <b>CVE crítico por atender</b>. Hay imagen nueva, la imagen se construye en la máquina o la CVE se está explotando ya."],
        [swatch("background:rgba(255,176,46,.15);border-left:3px solid #ffb02e"), "Ficha ámbar con CVE crítico: el parche existe, pero <b>aún no hay imagen</b> que lo traiga (o has aplazado su actualización). Toca esperar."],
        [swatch("background:#ff8a80;width:10px;height:10px"), "Cuadrado rosa: CVE crítico <b>sin arreglo</b> todavía. Toca esperar."],
        [`<span class="tri"></span>`, "Hay una actualización de la imagen (WUD)."],
        [img("protocol", "grey"), "Descolorido, con su estado: parado. El nombre en azul con ⚙: trabajando."],
        [swatch("background:#4fb6d6;width:30px;height:11px;opacity:.5"), "Una sala o planeta atenuado y «CAÍDO hace…»: el host no responde."],
      ] as Row[],
      pilots: "Pilotos = sesiones de Claude Code",
      pilotRows: [
        [img("rebelA"), "Trabajando o esperándote: sentada en su consola, con título, proyecto, estado y hace cuánto. Primero las que te necesitan."],
        [img("pilotStand", "normal", 2), "Libre: ha terminado y puedes darle otra cosa. Las usadas hace menos, primero. Cuando cambia de estado, camina a su nuevo sitio."],
        [img("pilotSit", "normal", 2), "Más de 2 h libre: se sienta y echa una cabezada, con su «z»."],
        [`${chip("#ffe27a")} <b class="bang">!</b>`, "<b>Te necesita</b> (un permiso o una respuesta). Sale también arriba, en la franja, y en el título de la pestaña."],
        [`${chip("#7fe3ff")} ${img("rebelB", "normal", 2)}`, "Cuadrado cian que parpadea y nombre en blanco: trabajando."],
        [img("pilotStand", "ghost", 2), "Fantasma: sin señal (más de 6 h sin noticias) o terminada."],
        [rc("on"), "Con Remote Control: la puedes abrir desde claude.ai o el móvil."],
        [rc("off"), "Sin Remote Control: solo desde la terminal donde se abrió."],
        [rc("unk"), "No se sabe (llegó por un hook sin registro)."],
      ] as Row[],
      threats: "Amenazas",
      threatRows: [
        [img("sithFighter", "normal", 3), "<b>Caza Sith</b>: ataca al contenedor que tiene un CVE crítico por atender."],
        [img("sithLord"), "<b>Lord Sith</b>: alertas <b>críticas</b> de Grafana disparadas en ese host (×N si son varias). En rojo en el panel."],
        [img("sithInquisitor"), "<b>Inquisidor</b>: <b>avisos</b> (warning) disparados en ese host. En naranja en el panel. Las alertas info solo salen en la lista."],
        [img("sithFighter", "normal", 3), "<b>Nave Sith a la deriva</b>, junto a la puerta: alertas que no son de ninguna máquina."],
        [swatch("background:repeating-linear-gradient(90deg,#ef3b30 0 3px,transparent 3px 8px);height:18px"), "<b>Bloqueo imperial</b>: las webs fallan por TLS desde casa. Es el bloqueo de LaLiga, no una caída."],
      ] as Row[],
      gauges: "Medidores",
      gaugeRows: [
        [`${bar(0.4, "")}`, "CPU, RAM y disco (GPU en la nave). Verde normal…"],
        [`${bar(0.8, "warn")}`, "…naranja por encima del 75 %…"],
        [`${bar(0.95, "crit")}`, "…rojo por encima del 90 %. En Ajustes puedes decir qué RAM es normal en cada máquina."],
        [swatch("background:radial-gradient(#aab0be,transparent 70%)"), "Humo: la CPU está por encima del 90 %."],
        [img("shuttle", "normal", 2), "Una lanzadera sale de la puerta: se acaba de desplegar o recuperar algo en esa máquina."],
        [tankImg, "<b>Depósitos</b>: lo que queda de las 5 h de cada IA; baja según lo gastas. Naranja con un 25 % o menos, rojo con un 10 %. En gris: «?», no responde; «–», no tiene ese límite."],
        [rackImg, "<b>Almacén</b>: lo que queda de la semana, un barril por cada 10 %. Dos columnas: modelos con cuotas separadas."],
        [img("tanker", "normal", 2), "Un carguero llega de la puerta: se ha renovado una cuota y llena su depósito o su estante."],
      ] as Row[],
      controls: "Controles",
      controlText: touch()
        ? "Arrastrar: mover el mapa · Pellizcar: zoom · Tocar: abrir su ficha · En la ficha de una máquina, deslizar a los lados: pasar a la siguiente"
        : "Rueda: zoom · Arrastrar: mover · Doble clic o ◎: centrar · + −: zoom · Clic: detalle en el panel · / : buscar · Esc: cerrar · ☰: plegar el panel",
    },
    en: {
      title: "Legend",
      close: "Close",
      places: "Places",
      placeRows: [
        [img("skywalker", "normal", 2), `<b>Jedi base</b>: its walls are ${at("base")}; what is inside runs inside it (the bridge is often a VM of it).`],
        [img("solo", "normal", 2), `<b>Command bridge</b>: ${at("bridge")}, at the holotable. Pilots and droids in the room = what runs there.`],
        [eyeImg, `<b>Computer room</b>: ${at("computer")}, a box of its own (the NAS, say).`],
        [img("chewie", "normal", 2), `<b>Hangar</b>: the ship ${at("hangar")} with ${at("copilot")} as copilot. The engine bars light up with CPU/GPU load.`],
        [img("grogu", "normal", 2), `<b>Pod</b>: ${at("pod")}, a laptop that comes and goes; it floats outside home. Lights up with sessions; its pilots (and those of machines with no place) stand next to it.`],
        [planetImg, `<b>Planets</b>: distant machines, ${at("planet1")} and ${at("planet2")}. Grey and “DOWN” when they do not answer.`],
        [gateImg, "<b>Outer Rim gate</b>: the internet. Click it to see the sites."],
        [lamps, "One beacon per public site: green up, orange blocked, red down (blinking)."],
        [lanIcons, "<b>Radar · home network</b>: every device on the network with an icon of what it is (router, NAS, TV, phone, smart home…). Grey = not seen now; gold mark = new device."],
        [swatch("background:repeating-linear-gradient(90deg,#7fe3ff 0 6px,transparent 6px 12px);height:3px;margin-top:9px"), "<b>Hyperspace lanes</b>: from home to the planets. Red when the planet does not answer."],
      ] as Row[],
      units: "Droids = containers",
      unitText: {
        protocol: "apps you use (immich, jellyfin, home assistant…)",
        astromech: "data: databases, caches, sync",
        probe: "monitoring (prometheus, grafana, alloy, exporters…)",
        trooper: "gates: proxies, tunnels, CrowdSec",
        hunter: "scrapers and downloaders",
        bb8: "Hermes",
        jawa: "unclassified (no rule matches it)",
      } as Record<Faction, string>,
      marks: "Marks on droids",
      markRows: [
        [swatch("background:rgba(127,227,255,.15);border-left:3px solid #7fe3ff"), "<b>Card</b>: something is pending, and it says what. The healthy ones stand in formation, by type."],
        [critImg("protocol"), "Blinking red outline: a <b>critical CVE to deal with</b>. There is a newer image, the image is built on the machine, or the CVE is already being exploited."],
        [swatch("background:rgba(255,176,46,.15);border-left:3px solid #ffb02e"), "Amber card with a critical CVE: the patch exists, but <b>no image has it yet</b> (or you put off its update). Wait."],
        [swatch("background:#ff8a80;width:10px;height:10px"), "Pink square: critical CVE with <b>no fix</b> yet. Wait."],
        [`<span class="tri"></span>`, "An image update is available (WUD)."],
        [img("protocol", "grey"), "Washed out, with its status: stopped. Blue name with ⚙: working."],
        [swatch("background:#4fb6d6;width:30px;height:11px;opacity:.5"), "A dimmed room or planet with “DOWN … ago”: the host does not answer."],
      ] as Row[],
      pilots: "Pilots = Claude Code sessions",
      pilotRows: [
        [img("rebelA"), "Working or waiting for you: seated at its console, with title, project, state and how long. The ones that need you first."],
        [img("pilotStand", "normal", 2), "Free: it finished and you can give it something else. The most recently used first. When its state changes it walks to its new spot."],
        [img("pilotSit", "normal", 2), "Free for over 2 h: it sits down and dozes, with its “z”."],
        [`${chip("#ffe27a")} <b class="bang">!</b>`, "<b>Needs you</b> (a permission or an answer). Also shown in the strip at the top and in the tab title."],
        [`${chip("#7fe3ff")} ${img("rebelB", "normal", 2)}`, "Blinking cyan square and a white name: working."],
        [img("pilotStand", "ghost", 2), "Ghost: no signal (6 h without news) or ended."],
        [rc("on"), "Remote Control on: you can open it from claude.ai or your phone."],
        [rc("off"), "No Remote Control: only from the terminal it was opened in."],
        [rc("unk"), "Unknown (reported by a hook with no registry entry)."],
      ] as Row[],
      threats: "Threats",
      threatRows: [
        [img("sithFighter", "normal", 3), "<b>Sith fighter</b>: attacks the container that has a critical CVE to deal with."],
        [img("sithLord"), "<b>Sith lord</b>: <b>critical</b> Grafana alerts firing on that host (×N when several). Red in the panel."],
        [img("sithInquisitor"), "<b>Inquisitor</b>: <b>warnings</b> firing on that host. Orange in the panel. Info alerts only show in the list."],
        [img("sithFighter", "normal", 3), "<b>Sith ship adrift</b> by the gate: alerts that belong to no machine."],
        [swatch("background:repeating-linear-gradient(90deg,#ef3b30 0 3px,transparent 3px 8px);height:18px"), "<b>Imperial blockade</b>: sites fail TLS from home. That is the LaLiga blocking, not an outage."],
      ] as Row[],
      gauges: "Gauges",
      gaugeRows: [
        [`${bar(0.4, "")}`, "CPU, RAM and disk (GPU on the ship). Green is normal…"],
        [`${bar(0.8, "warn")}`, "…orange above 75 %…"],
        [`${bar(0.95, "crit")}`, "…red above 90 %. The settings can say what RAM use is normal on each machine."],
        [swatch("background:radial-gradient(#aab0be,transparent 70%)"), "Smoke: the CPU is above 90 %."],
        [img("shuttle", "normal", 2), "A shuttle leaves the gate: something was just deployed or came back on that machine."],
        [tankImg, "<b>Tanks</b>: what is left of each AI's 5 hours; it goes down as you spend it. Orange at 25 % or less, red at 10 %. In grey: “?”, not answering; “–”, it has no such limit."],
        [rackImg, "<b>Store</b>: what is left of the week, a barrel for each 10 %. Two columns: models with separate quotas."],
        [img("tanker", "normal", 2), "A tanker comes from the gate: a quota started again and it fills its tank or its rack."],
      ] as Row[],
      controls: "Controls",
      controlText: touch()
        ? "Drag: move the map · Pinch: zoom · Tap: open its card · On a machine's card, swipe sideways: next machine"
        : "Wheel: zoom · Drag: pan · Double click or ◎: recenter · + −: zoom · Click: details in the panel · / : search · Esc: close · ☰: fold the panel",
    },
  };
}

const rows = (list: Row[]) => list.map(([v, txt]) => `<li><span class="lg-v">${v}</span><span>${txt}</span></li>`).join("");

export function legendHtml(): string {
  const L = text()[getLang()];
  return `<div class="legend-card" aria-label="${L.title}">
    <button class="close" aria-label="${L.close}" title="${L.close}">✕</button>
    <h2>${L.title}</h2>
    <div class="lg-cols">
      <section><h3>${L.pilots}</h3><ul>${rows(L.pilotRows)}</ul>
        <h3>${L.threats}</h3><ul>${rows(L.threatRows)}</ul></section>
      <section><h3>${L.marks}</h3><ul>${rows(L.markRows)}</ul>
        <h3>${L.units}</h3><ul>${rows(FACTIONS.map(([f, s]) => [img(s), `<b>${tFaction(f)}</b>: ${L.unitText[f]}`]))}</ul></section>
      <section><h3>${L.places}</h3><ul>${rows(L.placeRows)}</ul>
        <h3>${L.gauges}</h3><ul>${rows(L.gaugeRows)}</ul></section>
    </div>
    <p class="lg-controls"><b>${L.controls}:</b> ${L.controlText}</p>
  </div>`;
}
