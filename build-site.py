"""Rebuild docs/index.html (the local website) from docs/platform.html."""
from pathlib import Path
docs = Path(__file__).parent / "docs"
h = (docs / "platform.html").read_text()
bar = ('<div class="sitebar"><b>Shipwright research</b><a href="index.html">Platform doc</a>'
       '<a href="view.html?f=PLATFORM.md">Markdown version</a>'
       '<a href="view.html?f=UI-SPEC-PENCIL.md">Pencil UI spec</a>'
       '<a href="view.html?f=build%2FREADME.md">Build docs</a>'
       '<a href="view.html?f=build%2Farchitecture%2Foverview.md">Architecture</a>'
       '<a href="view.html?f=sessions%2F2026-12-09.md">Session log</a>'
       '<a href="view.html?f=research%2Fagentic-landscape.md">Agentic landscape</a>'
       '<a href="view.html?f=research%2Fagent-orchestrator.md">Agent Orchestrator</a></div>\n')
css = (".sitebar{display:flex;flex-wrap:wrap;gap:6px 20px;align-items:center;padding:10px max(5vw,16px);"
       "background:var(--ink);color:var(--bg);font-size:14px}\n.sitebar b{margin-right:8px}\n"
       ".sitebar a{color:var(--bg);text-decoration:none;opacity:.85}\n"
       ".sitebar a:hover{opacity:1;text-decoration:underline}\n")
assert h.count("<body>") == 1 and h.count("</style>") == 1
h = h.replace("</style>", css + "</style>").replace("<body>", "<body>\n" + bar, 1)
(docs / "index.html").write_text(h)
print("docs/index.html rebuilt")
