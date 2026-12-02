/*
 * tabby-hypr-palette — Tabby's terminal colours follow the wallpaper.
 *
 * Hypr Paper (a GNOME Shell extension) keeps, for each monitor, the accent
 * colour of its wallpaper ("monitor-colors") and a small palette of the
 * wallpaper's main colours ("monitor-palettes"). This plugin reads them with
 * gsettings, follows their changes, finds the monitor the Tabby window is on,
 * and:
 *
 *   - tints the 16 ANSI colours of the current scheme towards the wallpaper:
 *     red stays a red, green a green… each one turns towards the nearest
 *     palette hue, keeping its lightness, and never below the contrast it had
 *     against the background (the prompt and `ls` stay readable);
 *   - gives the accent to the cursor, the selection, the active tab and the
 *     border of tabby-glass-menu's menus.
 *
 * The background and the main text colour stay those of the scheme, and
 * nothing is saved: the scheme in Tabby's settings is untouched, the colours
 * are applied to each terminal while Tabby runs. Off, the terminals go back
 * to the scheme.
 *
 * Plain JavaScript, no build step: Tabby provides @angular/*, tabby-core,
 * tabby-terminal and tabby-settings at runtime.
 */
'use strict'

const LOG = '[tabby-hypr-palette]'
const STYLE_ID = 'tabby-hypr-palette-style'
const SCHEMA = 'org.gnome.shell.extensions.hypr-paper'
const UUID = 'hypr-paper@oprtorino.net'

const DEFAULTS = {
    enabled: true,
    // how far the ANSI colours turn towards the wallpaper, 0 … 1
    strength: 0.6,
    ansi: true,
    cursor: true,
    selection: true,
    // opacity of the accent selection
    selectionOpacity: 0.3,
    tabs: true,
    glassMenu: true,
    // opacity of the glass menu border
    glassMenuOpacity: 0.6,
    // 'auto' (the monitor the window is on) or a monitor index, left to right
    monitor: 'auto',
    // a colour of the 256-colour palette (16-255) set to the accent, for the
    // shell prompt (POWERLEVEL9K_RULER_FOREGROUND=99…); 0 for none
    accentSlot: 99,
}

const COLOR_NAMES = [
    'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
    'brightBlack', 'brightRed', 'brightGreen', 'brightYellow',
    'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite',
]
// slots with a hue of their own; the others (black, white…) are neutrals
const CHROMATIC = new Set([1, 2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 14])

/* ------------------------------------------------------------ Colour math */

function clamp (v, lo, hi) {
    return Math.max(lo, Math.min(hi, v))
}

function num (v, fallback) {
    const n = Number(v)
    return Number.isFinite(n) ? n : fallback
}

/** '#rgb', '#rrggbb', '#rrggbbaa', 'rgb()/rgba()' → {r,g,b,a} (0-255, a 0-1) */
function parseColor (str) {
    if (typeof str !== 'string') return null
    const s = str.trim()
    let m = /^#([0-9a-f]{3,8})$/i.exec(s)
    if (m) {
        let h = m[1]
        if (h.length === 3 || h.length === 4) h = h.split('').map(c => c + c).join('')
        if (h.length !== 6 && h.length !== 8) return null
        const n = i => parseInt(h.slice(i, i + 2), 16)
        return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) / 255 : 1 }
    }
    m = /^rgba?\(([^)]+)\)$/i.exec(s)
    if (m) {
        const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number)
        if (p.length < 3 || p.slice(0, 3).some(x => !Number.isFinite(x))) return null
        return { r: p[0], g: p[1], b: p[2], a: Number.isFinite(p[3]) ? p[3] : 1 }
    }
    return null
}

function toHex ({ r, g, b }) {
    const h = v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')
    return `#${h(r)}${h(g)}${h(b)}`
}

function toRgba ({ r, g, b }, a) {
    return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${a})`
}

const lin = c => {
    c /= 255
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}
const unlin = c => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055)

/** sRGB → OKLCH {L 0-1, C, H radians} */
function toOklch ({ r, g, b }) {
    const R = lin(r), G = lin(g), B = lin(b)
    const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B)
    const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B)
    const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B)
    const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s
    const A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s
    const Bb = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
    return { L, C: Math.hypot(A, Bb), H: Math.atan2(Bb, A) }
}

/** OKLCH → linear sRGB (may be out of gamut) */
function oklchToLinear ({ L, C, H }) {
    const A = C * Math.cos(H), B = C * Math.sin(H)
    const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3
    const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3
    const s = (L - 0.0894841775 * A - 1.2914855480 * B) ** 3
    return [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    ]
}

/** OKLCH → sRGB, lowering the chroma until it fits */
function fromOklch (c) {
    let { C } = c
    for (let i = 0; i < 24; i++) {
        const rgb = oklchToLinear({ ...c, C })
        if (rgb.every(v => v >= -0.0005 && v <= 1.0005)) {
            const [r, g, b] = rgb.map(v => unlin(clamp(v, 0, 1)))
            return { r, g, b }
        }
        C *= 0.9
    }
    const [r, g, b] = oklchToLinear({ ...c, C: 0 }).map(v => unlin(clamp(v, 0, 1)))
    return { r, g, b }
}

function luminance ({ r, g, b }) {
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

function contrast (a, b) {
    const la = luminance(a), lb = luminance(b)
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/** signed shortest angle from a to b, radians */
function angleDiff (a, b) {
    let d = (b - a) % (2 * Math.PI)
    if (d > Math.PI) d -= 2 * Math.PI
    if (d < -Math.PI) d += 2 * Math.PI
    return d
}

/** xterm's default colours 16-255: the 6×6×6 cube and the 24 greys */
function defaultExtendedAnsi () {
    const out = []
    const level = v => (v === 0 ? 0 : 55 + v * 40)
    for (let i = 16; i < 232; i++) {
        const n = i - 16
        out.push(toHex({ r: level(Math.floor(n / 36)), g: level(Math.floor(n / 6) % 6), b: level(n % 6) }))
    }
    for (let i = 0; i < 24; i++) {
        const v = 8 + i * 10
        out.push(toHex({ r: v, g: v, b: v }))
    }
    return out
}

/* ---------------------------------------------------------------- Palette */

const MAX_HUE_REACH = (60 / 180) * Math.PI

/**
 * One ANSI colour turned towards the wallpaper palette.
 *
 * @param {{r,g,b}} base   - colour of the scheme
 * @param {object[]} hues  - saturated palette colours, as OKLCH
 * @param {number} strength - 0 … 1
 */
function tintChromatic (base, hues, strength) {
    const c = toOklch(base)
    if (!hues.length || c.C < 0.03) return base
    let best = null, bestDist = Infinity
    for (const p of hues) {
        const d = Math.abs(angleDiff(c.H, p.H))
        if (d < bestDist) {
            bestDist = d
            best = p
        }
    }
    if (bestDist > MAX_HUE_REACH) return base
    const w = strength * (1 - bestDist / MAX_HUE_REACH * 0.5)
    return fromOklch({
        L: c.L,
        C: c.C + (best.C - c.C) * w * 0.6,
        H: c.H + angleDiff(c.H, best.H) * w,
    })
}

/** A neutral (black, white…) with a hint of the accent hue */
function tintNeutral (base, accent, strength) {
    if (!accent) return base
    const c = toOklch(base)
    const a = toOklch(accent)
    return fromOklch({ L: c.L, C: c.C + 0.025 * strength, H: a.H })
}

/**
 * Keeps `color` at least as readable on `bg` as `base` was (and never below
 * 3:1 if it was above): moves its lightness away from the background.
 */
function keepContrast (color, base, bg) {
    if (!bg) return color
    const target = Math.min(contrast(base, bg), Math.max(3, contrast(base, bg) * 0.95))
    if (contrast(color, bg) >= target) return color
    const c = toOklch(color)
    const dir = luminance(bg) < 0.18 ? 1 : -1
    for (let i = 0; i < 40; i++) {
        c.L = clamp(c.L + dir * 0.01, 0, 1)
        const out = fromOklch(c)
        if (contrast(out, bg) >= target) return out
    }
    return base
}

/**
 * The 16 ANSI colours of a scheme, turned towards a wallpaper palette.
 *
 * @param {string[]} colors - 16 CSS colours
 * @param {number[][]} palette - [[r,g,b], …] from Hypr Paper
 * @param {number[]|null} accentRgb - [r,g,b]
 * @param {string|null} background - CSS colour of the terminal background
 * @param {number} strength - 0 … 1
 * @returns {string[]} 16 '#rrggbb'
 */
function tintAnsi (colors, palette, accentRgb, background, strength) {
    const hues = (palette || [])
        .map(([r, g, b]) => toOklch({ r, g, b }))
        .filter(c => c.C >= 0.05 && c.L >= 0.25)
    const accent = accentRgb ? { r: accentRgb[0], g: accentRgb[1], b: accentRgb[2] } : null
    const bg = parseColor(background)
    const bgOpaque = bg && bg.a > 0.05 ? bg : null
    return colors.map((css, i) => {
        const base = parseColor(css)
        if (!base) return css
        const tinted = CHROMATIC.has(i)
            ? tintChromatic(base, hues, strength)
            : tintNeutral(base, accent, strength)
        return toHex(keepContrast(tinted, base, bgOpaque))
    })
}

/**
 * The xterm theme with the wallpaper colours on top of `base`.
 *
 * @param {object} base - xterm ITheme set by Tabby
 * @param {{palette, accent}} wall - colours of the window's monitor
 * @param {object} s - settings
 * @param {string|null} schemeBackground - opaque background of the scheme,
 *     for the contrast checks (the xterm one may be transparent)
 */
function buildTheme (base, wall, s, schemeBackground) {
    const theme = { ...base }
    const accent = wall.accent ? { r: wall.accent[0], g: wall.accent[1], b: wall.accent[2] } : null
    if (s.ansi && wall.palette?.length) {
        const colors = COLOR_NAMES.map(n => base[n])
        if (colors.every(c => typeof c === 'string')) {
            tintAnsi(colors, wall.palette, wall.accent, schemeBackground ?? base.background, s.strength)
                .forEach((c, i) => { theme[COLOR_NAMES[i]] = c })
        }
    }
    if (accent && s.cursor) {
        theme.cursor = toHex(accent)
        const bg = parseColor(schemeBackground ?? base.background)
        if (bg) theme.cursorAccent = toHex(bg)
    }
    if (accent && s.selection) {
        theme.selectionBackground = toRgba(accent, clamp(num(s.selectionOpacity, 0.3), 0, 1))
    }
    const slot = Math.round(num(s.accentSlot, 0))
    if (accent && slot >= 16 && slot <= 255) {
        const ext = Array.isArray(base.extendedAnsi) && base.extendedAnsi.length === 240
            ? [...base.extendedAnsi]
            : defaultExtendedAnsi()
        ext[slot - 16] = toHex(accent)
        theme.extendedAnsi = ext
    }
    return theme
}

/* ------------------------------------------------------------ Hypr Paper */

/** Picks the entry of a Hypr Paper map for a display */
function pickForDisplay (map, display, displays) {
    if (!map || !display) return null
    const b = display.bounds
    const byGeometry = map[`${b.width}x${b.height}@${b.x},${b.y}`]
    if (byGeometry) return byGeometry
    const sorted = [...displays].sort((p, q) => p.bounds.x - q.bounds.x || p.bounds.y - q.bounds.y)
    return map[`idx:${sorted.findIndex(d => d.id === display.id)}`] ?? null
}

/** Reads and watches Hypr Paper's keys with the gsettings command */
class HyprPaperSource {
    constructor (onChange) {
        this.onChange = onChange
        this.colors = {}
        this.palettes = {}
        this.monitor = null
        this.timer = null
        this.schemaDir = this.findSchemaDir()
    }

    findSchemaDir () {
        let fs, path, os
        try {
            fs = require('fs')
            path = require('path')
            os = require('os')
        } catch (_) {
            return null
        }
        const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share')
        const dirs = [path.join(dataHome, 'gnome-shell', 'extensions', UUID, 'schemas')]
        for (const d of (process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':')) {
            if (d) dirs.push(path.join(d, 'gnome-shell', 'extensions', UUID, 'schemas'))
        }
        return dirs.find(d => fs.existsSync(path.join(d, 'gschemas.compiled'))) ?? null
    }

    args (...rest) {
        return this.schemaDir ? ['--schemadir', this.schemaDir, ...rest] : rest
    }

    readKey (key) {
        return new Promise(resolve => {
            let cp
            try {
                cp = require('child_process')
            } catch (_) {
                return resolve({})
            }
            cp.execFile('gsettings', this.args('get', SCHEMA, key), { timeout: 3000 }, (err, stdout) => {
                if (err) return resolve({})
                // a GVariant string: '…' around the JSON (which has no single quotes)
                const s = String(stdout).trim().replace(/^'|'$/g, '')
                try {
                    resolve(JSON.parse(s) || {})
                } catch (_) {
                    resolve({})
                }
            })
        })
    }

    async read () {
        const [colors, palettes] = await Promise.all([this.readKey('monitor-colors'), this.readKey('monitor-palettes')])
        this.colors = colors
        this.palettes = palettes
        this.onChange()
    }

    start () {
        if (!this.schemaDir) {
            console.warn(LOG, 'Hypr Paper schema not found: no wallpaper colours')
            return
        }
        this.read()
        this.watch()
    }

    watch () {
        let cp
        try {
            cp = require('child_process')
        } catch (_) {
            return
        }
        try {
            this.monitor = cp.spawn('gsettings', this.args('monitor', SCHEMA), { stdio: ['ignore', 'pipe', 'ignore'] })
        } catch (e) {
            console.warn(LOG, 'gsettings monitor failed', e)
            return
        }
        this.monitor.stdout.on('data', data => {
            if (!/monitor-(colors|palettes)/.test(String(data))) return
            clearTimeout(this.timer)
            this.timer = setTimeout(() => this.read(), 200)
        })
        this.monitor.on('exit', () => { this.monitor = null })
    }

    stop () {
        clearTimeout(this.timer)
        this.monitor?.kill()
        this.monitor = null
    }
}

/* ---------------------------------------------------------- Window monitor */

function electronRemote () {
    try {
        return require('@electron/remote')
    } catch (_) {
        return null
    }
}

/** The display the window is on (by its centre), and all displays */
function currentDisplay () {
    const remote = electronRemote()
    if (!remote) return { display: null, displays: [] }
    try {
        const win = remote.getCurrentWindow()
        const b = win.getBounds()
        const displays = remote.screen.getAllDisplays()
        const display = remote.screen.getDisplayNearestPoint({
            x: Math.round(b.x + b.width / 2),
            y: Math.round(b.y + b.height / 2),
        })
        return { display, displays }
    } catch (_) {
        return { display: null, displays: [] }
    }
}

/* ---------------------------------------------------------------- Angular */

let NgModule, Injectable, Component, CommonModule, FormsModule
let TabbyCore, ConfigProvider, ConfigService, TerminalDecorator, SettingsTabProvider
try {
    ({ NgModule, Injectable, Component } = require('@angular/core'))
    ;({ CommonModule } = require('@angular/common'))
    ;({ FormsModule } = require('@angular/forms'))
    TabbyCore = require('tabby-core')
    ;({ ConfigProvider, ConfigService } = TabbyCore)
    ;({ TerminalDecorator } = require('tabby-terminal'))
    ;({ SettingsTabProvider } = require('tabby-settings'))
} catch (_) {
    // outside Tabby (tests): only the colour functions are exported
}

const CSS = s => `
${s.tabs ? `
tab-header.active, .tab-header.active {
    box-shadow: inset 0 -2px 0 0 var(--thp-accent) !important;
}` : ''}
${s.glassMenu ? `
.tgm-panel {
    border-color: var(--thp-accent-border) !important;
}` : ''}
`

class HyprPaletteService {
    constructor (config) {
        this.config = config
        this.tabs = new Set()
        this.wall = { palette: null, accent: null }
        this.displayId = null
        this.source = new HyprPaperSource(() => this.refresh())
        this.started = false
        this.pollId = null
    }

    get settings () {
        return { ...DEFAULTS, ...(this.config.store?.hyprPalette || {}) }
    }

    start () {
        if (this.started) return
        this.started = true
        this.source.start()
        // the window may move to another monitor: check now and then
        this.pollId = setInterval(() => {
            const { display } = currentDisplay()
            if (display && display.id !== this.displayId) this.refresh()
        }, 2000)
        this.config.changed$?.subscribe(() => setTimeout(() => this.applyAll(), 50))
    }

    /** Colours of the window's monitor (or of the chosen one) */
    refresh () {
        const s = this.settings
        const { display, displays } = currentDisplay()
        this.displayId = display?.id ?? null
        let palette = null, accent = null
        if (s.monitor !== 'auto' && Number.isInteger(Number(s.monitor))) {
            palette = this.source.palettes[`idx:${Number(s.monitor)}`] ?? null
            accent = this.source.colors[`idx:${Number(s.monitor)}`] ?? null
        } else if (display) {
            palette = pickForDisplay(this.source.palettes, display, displays)
            accent = pickForDisplay(this.source.colors, display, displays)
        } else {
            palette = this.source.palettes['idx:0'] ?? null
            accent = this.source.colors['idx:0'] ?? null
        }
        this.wall = { palette, accent: accent ?? palette?.[0] ?? null }
        this.applyAll()
    }

    attach (tab) {
        this.tabs.add(tab)
        // Tabby sets the colours once the frontend is open: wait for them
        let tries = 0
        const tryApply = () => {
            if (!this.tabs.has(tab)) return
            if (tab.frontend?.configuredTheme || tries++ > 40) this.apply(tab)
            else setTimeout(tryApply, 250)
        }
        tryApply()
    }

    detach (tab) {
        this.tabs.delete(tab)
    }

    applyAll () {
        this.applyCss()
        for (const tab of this.tabs) this.apply(tab)
    }

    applyCss () {
        const doc = globalThis.document
        if (!doc) return
        const s = this.settings
        let style = doc.getElementById(STYLE_ID)
        const accent = this.wall.accent
        if (!s.enabled || !accent) {
            style?.remove()
            return
        }
        if (!style) {
            style = doc.createElement('style')
            style.id = STYLE_ID
            doc.head.appendChild(style)
        }
        const rgb = { r: accent[0], g: accent[1], b: accent[2] }
        doc.documentElement.style.setProperty('--thp-accent', toHex(rgb))
        doc.documentElement.style.setProperty('--thp-accent-border',
            toRgba(rgb, clamp(num(s.glassMenuOpacity, 0.6), 0, 1)))
        style.textContent = CSS(s)
    }

    /** The scheme's own (opaque) background, for the contrast checks */
    schemeBackground (tab) {
        try {
            const scheme = tab.profile?.terminalColorScheme ?? tab.frontend?.themes?._getActiveColorScheme?.()
            return scheme?.background ?? null
        } catch (_) {
            return null
        }
    }

    apply (tab) {
        const xterm = tab.frontend?.xterm
        if (!xterm) return
        // what Tabby set last; a new one replaces our base
        const base = tab.frontend.configuredTheme ?? tab._thpBase ?? xterm.options.theme
        if (!base) return
        tab._thpBase = base
        const s = this.settings
        try {
            if (!s.enabled || (!this.wall.palette && !this.wall.accent)) {
                if (tab._thpApplied) {
                    xterm.options.theme = { ...base }
                    tab._thpApplied = false
                }
                return
            }
            xterm.options.theme = buildTheme(base, this.wall, s, this.schemeBackground(tab))
            tab._thpApplied = true
        } catch (e) {
            console.warn(LOG, 'apply failed', e)
        }
    }
}

const exportsForTests = {
    parseColor, toHex, toOklch, fromOklch, contrast, tintAnsi, buildTheme,
    pickForDisplay, defaultExtendedAnsi, DEFAULTS, COLOR_NAMES,
}

if (!NgModule) {
    module.exports = exportsForTests
} else {
    HyprPaletteService.ctorParameters = () => [{ type: ConfigService }]
    Injectable({ providedIn: 'root' })(HyprPaletteService)

    class HyprPaletteDecorator extends TerminalDecorator {
        constructor (service) {
            super()
            this.service = service
        }

        attach (tab) {
            if (!tab.frontend || !tab.frontend.xterm) return
            this.service.attach(tab)
        }

        detach (tab) {
            this.service.detach(tab)
            super.detach(tab)
        }
    }
    HyprPaletteDecorator.ctorParameters = () => [{ type: HyprPaletteService }]
    Injectable()(HyprPaletteDecorator)

    class HyprPaletteConfigProvider extends ConfigProvider {
        constructor () {
            super()
            this.defaults = { hyprPalette: { ...DEFAULTS } }
            this.platformDefaults = {}
        }
    }
    Injectable()(HyprPaletteConfigProvider)

    const SETTINGS_TEMPLATE = `
<h3>Hypr palette</h3>
<p class="thp-intro">
    Terminal colours from the wallpaper chosen with Hypr Paper (GNOME): the
    ANSI colours turn towards the wallpaper's palette, the accent goes to the
    cursor, the selection, the active tab and the glass menu border. The
    scheme in Tabby's settings is not changed.
</p>
<p class="thp-status">{{ status() }}</p>

<div class="form-line">
    <div class="header"><div class="title">Enable</div></div>
    <toggle [(ngModel)]="s.enabled" (ngModelChange)="save()"></toggle>
</div>

<div class="form-line">
    <div class="header">
        <div class="title">ANSI colours from the wallpaper</div>
        <div class="description">Red stays red, green stays green: each one turns towards the nearest wallpaper hue, without losing contrast</div>
    </div>
    <toggle [(ngModel)]="s.ansi" (ngModelChange)="save()"></toggle>
</div>

<div class="form-line">
    <div class="header">
        <div class="title">Strength</div>
        <div class="description">How far the ANSI colours turn towards the wallpaper</div>
    </div>
    <div class="thp-range">
        <input type="range" min="0" max="1" step="0.05" [(ngModel)]="s.strength" (ngModelChange)="save()">
        <span>{{ s.strength | number:'1.2-2' }}</span>
    </div>
</div>

<div class="form-line">
    <div class="header"><div class="title">Accent cursor</div></div>
    <toggle [(ngModel)]="s.cursor" (ngModelChange)="save()"></toggle>
</div>

<div class="form-line">
    <div class="header"><div class="title">Accent selection</div></div>
    <toggle [(ngModel)]="s.selection" (ngModelChange)="save()"></toggle>
</div>

<div class="form-line">
    <div class="header"><div class="title">Selection opacity</div></div>
    <div class="thp-range">
        <input type="range" min="0.1" max="0.8" step="0.05" [(ngModel)]="s.selectionOpacity" (ngModelChange)="save()">
        <span>{{ s.selectionOpacity | number:'1.2-2' }}</span>
    </div>
</div>

<div class="form-line">
    <div class="header"><div class="title">Accent on the active tab</div></div>
    <toggle [(ngModel)]="s.tabs" (ngModelChange)="save()"></toggle>
</div>

<div class="form-line">
    <div class="header">
        <div class="title">Glass menu border</div>
        <div class="description">The border of tabby-glass-menu's menus in the accent colour</div>
    </div>
    <toggle [(ngModel)]="s.glassMenu" (ngModelChange)="save()"></toggle>
</div>

<div class="form-line">
    <div class="header"><div class="title">Glass menu border opacity</div></div>
    <div class="thp-range">
        <input type="range" min="0.1" max="1" step="0.05" [(ngModel)]="s.glassMenuOpacity" (ngModelChange)="save()">
        <span>{{ s.glassMenuOpacity | number:'1.2-2' }}</span>
    </div>
</div>

<div class="form-line">
    <div class="header">
        <div class="title">Accent colour for the prompt</div>
        <div class="description">This colour of the 256-colour palette (16-255) becomes the accent, so the shell can use it: POWERLEVEL9K_RULER_FOREGROUND={{ s.accentSlot || 99 }} in .zshrc. 0 for none</div>
    </div>
    <input type="number" min="0" max="255" class="form-control thp-number" [(ngModel)]="s.accentSlot" (ngModelChange)="save()">
</div>

<div class="form-line">
    <div class="header">
        <div class="title">Monitor</div>
        <div class="description">Whose wallpaper: the one the window is on, or a fixed one (numbered left to right)</div>
    </div>
    <select class="form-control thp-select" [(ngModel)]="s.monitor" (ngModelChange)="save()">
        <option value="auto">Where the window is</option>
        <option *ngFor="let i of [0, 1, 2, 3]" [value]="'' + i">Monitor {{ i + 1 }}</option>
    </select>
</div>
`

    class HyprPaletteSettingsComponent {
        constructor (config, service) {
            this.config = config
            this.service = service
        }

        get s () {
            return this.config.store.hyprPalette
        }

        status () {
            const w = this.service.wall
            if (!this.service.source.schemaDir) return 'Hypr Paper not found'
            if (!w.palette && !w.accent) return 'No wallpaper colours yet: choose a wallpaper with Hypr Paper'
            return `Wallpaper palette: ${w.palette?.length ?? 0} colours`
        }

        save () {
            const s = this.config.store.hyprPalette
            s.strength = clamp(num(s.strength, DEFAULTS.strength), 0, 1)
            s.selectionOpacity = clamp(num(s.selectionOpacity, DEFAULTS.selectionOpacity), 0, 1)
            s.glassMenuOpacity = clamp(num(s.glassMenuOpacity, DEFAULTS.glassMenuOpacity), 0, 1)
            s.accentSlot = Math.round(clamp(num(s.accentSlot, DEFAULTS.accentSlot), 0, 255))
            this.config.save()
            this.service.refresh()
        }
    }
    HyprPaletteSettingsComponent.ctorParameters = () => [
        { type: ConfigService },
        { type: HyprPaletteService },
    ]
    Component({
        selector: 'hypr-palette-settings',
        template: SETTINGS_TEMPLATE,
        styles: [`
.thp-intro { opacity: 0.8; }
.thp-status { opacity: 0.6; font-style: italic; }
.thp-select { width: auto; min-width: 180px; }
.thp-number { width: 90px; }
.thp-range { display: flex; align-items: center; gap: 12px; min-width: 260px; }
.thp-range input { flex: 1; }
.thp-range span { min-width: 3.5em; text-align: right; font-variant-numeric: tabular-nums; }
`],
    })(HyprPaletteSettingsComponent)

    class HyprPaletteSettingsTabProvider extends SettingsTabProvider {
        constructor () {
            super()
            this.id = 'hypr-palette'
            this.icon = 'palette'
            this.title = 'Hypr palette'
        }

        getComponentType () {
            return HyprPaletteSettingsComponent
        }
    }
    Injectable()(HyprPaletteSettingsTabProvider)

    class HyprPaletteModule {
        constructor (service) {
            service.start()
        }
    }
    HyprPaletteModule.ctorParameters = () => [{ type: HyprPaletteService }]
    NgModule({
        imports: [CommonModule, FormsModule, TabbyCore.default],
        declarations: [HyprPaletteSettingsComponent],
        providers: [
            { provide: TerminalDecorator, useClass: HyprPaletteDecorator, multi: true },
            { provide: ConfigProvider, useClass: HyprPaletteConfigProvider, multi: true },
            { provide: SettingsTabProvider, useClass: HyprPaletteSettingsTabProvider, multi: true },
        ],
    })(HyprPaletteModule)

    module.exports = { default: HyprPaletteModule, HyprPaletteService, ...exportsForTests }
}
