package web

import "embed"

//go:embed index.html app.js style.css vim lib plugins manifest.json sw.js icon.svg icons
var FS embed.FS
