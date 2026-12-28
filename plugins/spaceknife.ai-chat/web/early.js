// Right after the program's script: a command the user chose can arrive before the modules are there.
"use strict";
window.early = [];
window.early.stop = sk.on("command", (c) => window.early.push(c));
