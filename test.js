// Checks of the colour functions, outside Tabby: node test.js
'use strict'
const assert = require('assert')
const t = require('./index.js')

const gruvbox = ['#282828', '#cc241d', '#98971a', '#d79921', '#458588', '#b16286', '#689d6a', '#a89984',
    '#928374', '#fb4934', '#b8bb26', '#fabd2f', '#83a598', '#d3869b', '#8ec07c', '#ebdbb2']
const bg = '#1d2021'
const palettes = {
    desert: [[214, 110, 39], [89, 171, 198], [201, 188, 58], [64, 174, 159], [234, 229, 215], [42, 21, 31]],
    city: [[180, 60, 80], [200, 140, 60], [60, 50, 45], [150, 150, 140]],
    grey: [[40, 40, 40], [128, 128, 128], [220, 220, 220]],
}

// parsing
assert.deepStrictEqual(t.parseColor('#abc'), { r: 170, g: 187, b: 204, a: 1 })
assert.strictEqual(t.parseColor('rgba(1, 2, 3, 0.5)').a, 0.5)
assert.strictEqual(t.parseColor('nope'), null)

// OKLCH round trip
for (const hex of gruvbox) {
    const back = t.toHex(t.fromOklch(t.toOklch(t.parseColor(hex))))
    assert.strictEqual(back, hex, `round trip ${hex}`)
}

const B = t.parseColor(bg)
for (const [name, pal] of Object.entries(palettes)) {
    for (const strength of [0.3, 0.6, 1]) {
        const out = t.tintAnsi(gruvbox, pal, pal[0], bg, strength)
        assert.strictEqual(out.length, 16)
        out.forEach((c, i) => {
            const before = t.contrast(t.parseColor(gruvbox[i]), B)
            const after = t.contrast(t.parseColor(c), B)
            // never less readable than the scheme, give or take 5%, and never below 3:1 when it was above
            assert.ok(after >= Math.min(before, Math.max(3, before * 0.95)) - 0.01,
                `${name} ${strength} ${t.COLOR_NAMES[i]} ${gruvbox[i]}→${c} contrast ${before.toFixed(2)}→${after.toFixed(2)}`)
        })
    }
}

// a grey wallpaper leaves the chromatic colours alone
const grey = t.tintAnsi(gruvbox, palettes.grey, null, bg, 1)
for (const i of [1, 2, 3, 4, 5, 6]) assert.strictEqual(grey[i], gruvbox[i])

// theme: accent on cursor and selection, background untouched
const base = { foreground: '#ebdbb2', background: '#00000000', cursor: '#ffffff' }
t.COLOR_NAMES.forEach((n, i) => { base[n] = gruvbox[i] })
const theme = t.buildTheme(base, { palette: palettes.desert, accent: palettes.desert[0] }, t.DEFAULTS, bg)
assert.strictEqual(theme.background, '#00000000')
assert.strictEqual(theme.foreground, '#ebdbb2')
assert.strictEqual(theme.cursor, '#d66e27')
assert.ok(theme.selectionBackground.startsWith('rgba(214, 110, 39'))

// accent in a 256-colour slot, the rest of the palette untouched
assert.strictEqual(theme.extendedAnsi.length, 240)
assert.strictEqual(theme.extendedAnsi[99 - 16], '#d66e27')
const ext = t.defaultExtendedAnsi()
assert.strictEqual(ext[196 - 16], '#ff0000')
assert.strictEqual(ext[238 - 16], '#444444')
assert.strictEqual(theme.extendedAnsi[238 - 16], '#444444')
const noSlot = t.buildTheme(base, { palette: palettes.desert, accent: palettes.desert[0] }, { ...t.DEFAULTS, accentSlot: 0 }, bg)
assert.strictEqual(noSlot.extendedAnsi, undefined)

// monitors: by geometry, then by left-to-right index
const displays = [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }, { id: 2, bounds: { x: 1920, y: 0, width: 2560, height: 1440 } }]
assert.deepStrictEqual(t.pickForDisplay({ '2560x1440@1920,0': [1, 2, 3] }, displays[1], displays), [1, 2, 3])
assert.deepStrictEqual(t.pickForDisplay({ 'idx:1': [4, 5, 6] }, displays[1], displays), [4, 5, 6])

console.log('ok')
