# tabby-hypr-palette

[Tabby](https://tabby.sh) plugin: the terminal colours follow the wallpaper
chosen with [Hypr Paper](https://github.com/paolocalosso/hypr-gnome), a GNOME
Shell extension, on the monitor the Tabby window is on.

- **ANSI colours**: the 16 colours of the current scheme turn towards the
  wallpaper's palette. Red stays a red, green a green: each colour moves
  towards the nearest wallpaper hue, keeping its lightness, and it never ends
  up less readable on the background than it was in the scheme. A prompt
  that uses the 16 colours (Powerlevel10k segments, `ls`, `git`) follows
  along.
- **Accent**: the wallpaper's accent colour on the cursor, the selection, the
  active tab and the border of [tabby-glass-menu](https://github.com/paolocalosso/tabby-glass-menu)'s
  menus.
- **Per monitor**: the window takes the colours of the wallpaper under it,
  and changes them when it moves to another monitor or when the wallpaper
  changes. A fixed monitor can be chosen instead.

The background, the main text colour and the scheme saved in Tabby's
settings are left alone: the colours are applied to the open terminals while
Tabby runs. Turned off, the terminals go back to the scheme.

## Requirements

- GNOME with Hypr Paper (it computes the accent and the palette of each
  wallpaper, in the `monitor-colors` and `monitor-palettes` keys). Choose a
  wallpaper with Hypr Paper once after installing it, so the palette exists.
- `gsettings` (in `PATH`, as on any GNOME system).

## Install

From Tabby: Settings → Plugins → search for `tabby-hypr-palette`.

From a checkout:

```bash
cd ~/.config/tabby/plugins && npm install ~/Documents/projects/js/tabby-hypr-palette
```

then restart Tabby. Settings → Hypr palette.

## Settings

| Setting | Default | |
|---|---|---|
| Enable | on | |
| ANSI colours from the wallpaper | on | |
| Strength | 0.6 | how far the ANSI colours turn towards the wallpaper |
| Accent cursor | on | |
| Accent selection | on | with its opacity (0.3) |
| Accent on the active tab | on | a line under the active tab |
| Glass menu border | on | with its opacity (0.6) |
| Accent colour for the prompt | 99 | this colour of the 256-colour palette becomes the accent (0 for none) |
| Monitor | where the window is | or a fixed one, numbered left to right |

## The accent in the shell prompt

The accent is also put in one colour of the 256-colour palette, 99 by
default, so the shell can draw with it: whatever uses colour 99 takes the
wallpaper's accent, per monitor, and changes with it (lines already drawn
too). For the Powerlevel10k ruler, in `.zshrc`:

```zsh
typeset -g POWERLEVEL9K_RULER_FOREGROUND=99
```

Pick a colour nothing else uses (the prompt's segments use 0-15, its greys
232-255).

## How it works

`gsettings get` reads Hypr Paper's keys (through its schema in the
extension's folder) and `gsettings monitor` follows them. The window's
monitor comes from Electron (`@electron/remote`), checked every two seconds.
For each terminal the plugin starts from the colours Tabby set
(`frontend.configuredTheme`), so a scheme change in the settings is picked up
and tinted again.

`node test.js` checks the colour functions: round trips, contrast never
below the scheme's, monitor lookup.

## License

MIT
