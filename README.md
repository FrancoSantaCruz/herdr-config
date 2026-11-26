# herdr-config

Mi configuración de [Herdr](https://herdr.dev): el layout `clawd`, mis mods, atajos y el fondo.
Es la carpeta `~/.config/herdr-app` versionada con git; el `.gitignore` es una lista blanca,
así que solo se sincroniza lo mío (lo que Herdr reescribe en cada arranque o es propio de cada
máquina, como `view.json`, `shared.json` o `layouts/.state/`, queda afuera).

## Qué hay

| Qué | Dónde |
|---|---|
| Layout principal | `layouts/clawd.json` (clon de `main`) |
| Árbol de archivos que abre el visor al lado de la terminal | `mods/my-files` |
| Visor/editor de archivos como pane (Ctrl+S guarda) | `mods/file-viewer` |
| Barra inferior: uso de Claude, switch **Fondo**, botón **Sync** | `mods/my-status` |
| Barra lateral y tabs | `mods/my-chrome`, `mods/my-tabs` |
| Fondo (collage) | `backgrounds/collage-v5.jpg` |
| Status line de Claude Code (alimenta el uso de la barra) | `claude/statusline.py` |
| Push-to-talk por voz y coach de inglés (**solo Windows**) | `mods/clawd`, `mods/coach` |

En Linux/macOS, `clawd` y `coach` se apagan solos (el coach oculta su bloque de la barra lateral).

## Instalar en otra máquina

1. Instalar Herdr, abrirlo una vez (crea `~/.config/herdr-app`) y cerrarlo.
2. Traer el repo encima de esa carpeta (sobrescribe `keys.json` y `settings.json` con los del repo):

   ```sh
   cd ~/.config/herdr-app
   git init -b main
   git remote add origin https://github.com/FrancoSantaCruz/herdr-config.git
   git fetch origin
   git checkout -f -B main --track origin/main
   ```

3. Para que el botón **Sync** pueda subir cambios: `gh auth login && gh auth setup-git`.
4. Abrir Herdr y elegir el layout: `ctrl-shift-l` hasta llegar a `clawd`, o
   `herdr-app do layout.switch '{"name":"clawd"}'`.
5. Uso de Claude en la barra: en `~/.claude/settings.json` de Claude Code:

   ```json
   "statusLine": { "type": "command", "command": "python3 ~/.claude/statusline.py" }
   ```

   La barra (`my-status`) copia `claude/statusline.py` a `~/.claude/` al arrancar si no existe.
   Si Claude Code se configura antes de abrir Herdr, copialo a mano:
   `mkdir -p ~/.claude && cp ~/.config/herdr-app/claude/statusline.py ~/.claude/`.

## Sincronizar

Botón **Sync** en la barra inferior: commitea lo local, trae lo de la otra máquina
(`pull --rebase`) y sube. Si las dos máquinas cambiaron lo mismo, no toca nada y avisa:
resolverlo a mano en `~/.config/herdr-app` con git.

Lo que ajustás con el mouse (ancho de la barra lateral, tamaños de paneles) es por máquina
y no se sincroniza.
