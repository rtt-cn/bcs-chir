"use strict"

// Hex geometry ported from Hex.cs / HexGrid.cs.
// BCS Turning Point (Chir) odd-q grid: q 1..31 column, r offset row.
// Label is "Q.CC" where CC = 30 - r.

const DATA = require('../data.js')
const GEOM = DATA.geometry

function onBoard(q, r) {
	return q >= 1 && q <= 31 && r >= -(q & 1) && r <= 30 - (q & 1)
}

function label(q, r) {
	return q + "." + String(30 - r).padStart(2, "0")
}

function fromLabel(text) {
	if (!text)
		return null
	const parts = String(text).trim().split(".")
	if (parts.length !== 2)
		return null
	const q = parseInt(parts[0], 10)
	const col = parseInt(parts[1], 10)
	if (!Number.isFinite(q) || !Number.isFinite(col))
		return null
	const r = 30 - col
	if (!onBoard(q, r))
		return null
	return { q, r }
}

function key(q, r) {
	return q + "," + r
}

function keyOf(hex) {
	return key(hex.q, hex.r)
}

function neighbor(q, r, dir) {
	const odd = q & 1
	switch (dir) {
	case 0: return { q: q - 1, r: r - 1 + odd }
	case 1: return { q, r: r - 1 }
	case 2: return { q: q + 1, r: r - 1 + odd }
	case 3: return { q: q + 1, r: r + odd }
	case 4: return { q, r: r + 1 }
	case 5: return { q: q - 1, r: r + odd }
	default: return { q, r }
	}
}

function neighbors(hex) {
	const result = []
	for (let dir = 0; dir < 6; dir++) {
		const next = neighbor(hex.q, hex.r, dir)
		if (onBoard(next.q, next.r))
			result.push(next)
	}
	return result
}

function distance(a, b) {
	const ar = a.r - (a.q - (a.q & 1)) / 2
	const br = b.r - (b.q - (b.q & 1)) / 2
	const dq = a.q - b.q
	const dr = ar - br
	const ds = -dq - dr
	return (Math.abs(dq) + Math.abs(ds) + Math.abs(dr)) / 2
}

function adjacent(a, b) {
	return distance(a, b) === 1
}

function center(hex) {
	return {
		x: GEOM.x0 + hex.q * GEOM.dx,
		y: GEOM.y0 + (hex.r + (hex.q & 1) * 0.5) * GEOM.dy,
	}
}

function pairKey(labelA, labelB) {
	return labelA < labelB ? labelA + "|" + labelB : labelB + "|" + labelA
}

function edgeKey(a, b) {
	return pairKey(label(a.q, a.r), label(b.q, b.r))
}

module.exports = {
	GEOM,
	onBoard,
	label,
	fromLabel,
	key,
	keyOf,
	neighbor,
	neighbors,
	distance,
	adjacent,
	center,
	pairKey,
	edgeKey,
}
