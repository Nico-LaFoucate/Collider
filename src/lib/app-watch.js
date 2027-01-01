// The apps whose card is not on screen (the user is on another tab, or in another prefix).
//
// A card watches its app and has the engine clear away what the app leaves running when it is closed. With no card
// nobody did: an After Effects closed while the Prefixes tab was open left its helpers running, and Repair fonts
// waited for them for as long as the user stayed there (Collider issue 9). A card hands its app over here when it
// goes, and takes it back when it is shown again.
import { isAppAlive, cleanExitApp } from "./api.js";

const EVERY = 1500;
const away = new Map();
const keyOf = (id, prefix) => `${prefix}\n${id}`;

export function watchAway(id, prefix) {
  const key = keyOf(id, prefix);
  if (away.has(key)) return;
  let asking = false;
  const timer = setInterval(async () => {
    if (asking) return;
    asking = true;
    try {
      // Still Running after that: a second copy or a launcher had ended, the app itself is open.
      if (!(await isAppAlive(id, prefix)) && (await cleanExitApp(id, prefix))?.step !== "Running") stop(key, timer);
    } catch (_) { stop(key, timer); }
    finally { asking = false; }
  }, EVERY);
  away.set(key, timer);
}

function stop(key, timer) {
  clearInterval(timer);
  if (away.get(key) === timer) away.delete(key);
}

/** The card is back and watches for itself. */
export function takeBack(id, prefix) {
  const key = keyOf(id, prefix);
  if (away.has(key)) stop(key, away.get(key));
}
