# Personalizaciones (layout `clawd`)

- Archivos: el panel Files usa `my-files` (clon de `files`); click en un archivo abre/retargetea
  el pane `file-viewer` a la derecha (uno por tab, vía shared `file-viewer:<tab>`), y devuelve el foco a la terminal.
  El visor es editable (Ctrl+S guarda con writeTextFile + snapshot esperado, respeta CRLF; remoto o >400KB = solo lectura).
- Fondo: `work-body` tiene `backgrounds/collage-v5.jpg` (fit cover); panes con background transparente
  y root `terminal_opacity: 0.55`. Sidebar, tabs y status bar quedan en su color.
- El collage se regenera con `~/collage-work/masonry.py <carpeta> <salida.jpg> [W H] [cols] [seed]`
  (venv en `~/collage-work/.venv`; usado: 11 columnas, `EXCLUDE=35f28ef58fb47d215a0e674bc5df884a.jpg`). Fuente: `~/Downloads/herdr_background`.
- Switch "Fondo" en `my-status` (barra inferior): apaga/prende el collage editando SOLO los campos de fondo
  del archivo del layout (work-body.background, terminal_opacity, pane background). Lo prendido se guarda en
  shared `bg-toggle.saved`. NUNCA usar `layout.set` para esto: reemplaza el árbol y borra `layouts/.state/<layout>.json`
  (ya pasó una vez; por eso el ancho de sidebar 480 y los weights agents/coach/files 1/3.4/2.4 están fijos en el archivo).
- Esta carpeta es un repo git público (github.com/FrancoSantaCruz/herdr-config). `.gitignore` = lista blanca
  (solo mods/layouts/keys/settings propios). Botón "Sync" en `my-status`: add+commit, pull --rebase, push (manual, no automático).
- `clawd` y `coach` son solo Windows: fuera de Windows no arrancan; coach hace `layout.hide coach` (click por máquina).
- `claude/statusline.py` = copia del status line de Claude Code que escribe ~/.claude/usage.json (lo lee my-status).
