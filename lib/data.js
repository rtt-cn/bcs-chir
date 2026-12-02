"use strict"

const DATA = require('../data.js')

const FORMATIONS = DATA.formations
const UNITS = DATA.units
const UNIT_BY_KEY = new Map(UNITS.map(u => [u.key, u]))
for (const f of FORMATIONS) f.key = f.side + "|" + f.id
const FORMATION_BY_KEY = new Map(FORMATIONS.map(f => [f.key, f]))

const TERRAIN_TYPES = DATA.terrainTypes
const TERRAIN = DATA.terrain
const EDGES = DATA.edges
const ROADS = DATA.roads
const MARKS = DATA.marks
const REPLACEMENTS = DATA.replacements
const GEOM = DATA.geometry
const SCENARIOS = DATA.scenarios || {}
const DEFAULT_SCENARIO = Object.keys(SCENARIOS)[0]

function scenarioData(scenario) {
	return SCENARIOS[scenario] || SCENARIOS[DEFAULT_SCENARIO] || { turns: [], reinforcements: [], setup: { pieces: [], formations: [] }, destroyed: [], cols: 31 }
}

function turnsFor(scenario) { return scenarioData(scenario).turns }
function reinforcementsForAll(scenario) { return scenarioData(scenario).reinforcements }
function setupFor(scenario) { return scenarioData(scenario).setup }
function destroyedFor(scenario) { return scenarioData(scenario).destroyed || [] }
function colsFor(scenario) { return scenarioData(scenario).cols || 31 }
const TURNS = turnsFor(DEFAULT_SCENARIO)
const REINFORCEMENTS = reinforcementsForAll(DEFAULT_SCENARIO)
const SETUP = setupFor(DEFAULT_SCENARIO)

const ENTRY_ZONES = {}
for (const [hex, marks] of Object.entries(MARKS)) {
	for (const mark of marks) {
		const m = /^入场区 (.+)$/.exec(mark)
		if (m) {
			;(ENTRY_ZONES[m[1]] = ENTRY_ZONES[m[1]] || []).push(hex)
		}
	}
}

const SUPPLY_SOURCES = { Allied: [], Axis: [] }
for (const [hex, marks] of Object.entries(MARKS)) {
	for (const mark of marks) {
		if (mark === "Allied补给源") SUPPLY_SOURCES.Allied.push(hex)
		if (mark === "Axis补给源") SUPPLY_SOURCES.Axis.push(hex)
	}
}

function unit(key) {
	return UNIT_BY_KEY.get(key) || null
}

function formation(key) {
	return FORMATION_BY_KEY.get(key) || null
}

function formationsOfSide(side) {
	return FORMATIONS.filter(f => f.side === side)
}

function unitsOfFormation(side, id) {
	return UNITS.filter(u => u.side === side && u.formation === id)
}

function face(unitDef, index) {
	if (!unitDef || !unitDef.faces.length)
		return null
	return unitDef.faces[Math.max(0, Math.min(unitDef.faces.length - 1, index | 0))]
}

function maxSteps(unitDef) {
	return unitDef ? unitDef.maxSteps : 0
}

function supportFaceOf(unitDef) {
	if (!unitDef) return -1
	return unitDef.faces.findIndex(f => f.faceMark === "S")
}

function dutyFaceOf(unitDef) {
	if (!unitDef) return 0
	const i = unitDef.faces.findIndex(f => f.faceMark !== "S")
	return i < 0 ? 0 : i
}

function deployFaceOf(unitDef) {
	if (!unitDef) return 0
	const i = unitDef.faces.findIndex(f => f.faceMark === "D")
	return i < 0 ? dutyFaceOf(unitDef) : i
}

function supportDisplayFace(unitDef) {
	const i = supportFaceOf(unitDef)
	return i < 0 ? deployFaceOf(unitDef) : i
}

function moveFaceOf(unitDef) {
	if (!unitDef) return 0
	const i = unitDef.faces.findIndex(f => f.faceMark === "M")
	return i < 0 ? dutyFaceOf(unitDef) : i
}

function isAlwaysSupport(unitDef) {
	return !!unitDef && unitDef.faces.length === 1 && unitDef.faces[0].faceMark === "S"
}

function canBeSupport(unitDef) {
	if (!unitDef || unitDef.kind !== "战斗单位")
		return false
	const i = supportFaceOf(unitDef)
	if (i >= 0)
		return !unitDef.faces[i].dual
	for (const f of unitDef.faces)
		if (f.dual)
			return false
	return unitDef.hasArmor
}

function canUseArmorSupport(unitDef, f) {
	if (!unitDef || !f)
		return false
	if (unitDef.kind !== "战斗单位" || f.dual)
		return false
	if (f.armor <= 0)
		return f.armorType === "突击箭头"
	return false
}

function replaceKind(unitDef) {
	return unitDef && unitDef.hasArmor ? "装甲" : "非装甲"
}

function armorBucket(armorType) {
	switch (armorType) {
	case "红色": return "红"
	case "受限":
	case "轻": return "受限"
	case "拒止": return "拒止"
	default: return ""
	}
}

function defaultSupport(formationDef) {
	if (!formationDef) return []
	return unitsOfFormation(formationDef.side, formationDef.id)
		.filter(isAlwaysSupport)
		.map(u => u.key)
}

function commandOf(state, unitDef) {
	if (!unitDef)
		return null
	if (unitDef.formation !== "独立")
		return formation(unitDef.side + "|" + unitDef.formation)
	if (!state || !state.formations)
		return null
	const status = state.formations.find(f => f.attached && f.attached.includes(unitDef.key))
	return status ? formation(status.key) : null
}

function terrainOf(hex) {
	if (!hex) return null
	const label = typeof hex === "string" ? hex : labelOf(hex)
	return TERRAIN[label] || null
}

function typeOf(hex) {
	const t = terrainOf(hex)
	return t ? TERRAIN_TYPES[t] || null : null
}

function markList(hex) {
	const label = typeof hex === "string" ? hex : labelOf(hex)
	return MARKS[label] || []
}

function pairKey(a, b) {
	return a < b ? a + "|" + b : b + "|" + a
}

function edgeTypes(hexA, hexB) {
	const la = typeof hexA === "string" ? hexA : labelOf(hexA)
	const lb = typeof hexB === "string" ? hexB : labelOf(hexB)
	return EDGES[pairKey(la, lb)] || null
}

function roadTypes(hexA, hexB) {
	const la = typeof hexA === "string" ? hexA : labelOf(hexA)
	const lb = typeof hexB === "string" ? hexB : labelOf(hexB)
	return ROADS[pairKey(la, lb)] || null
}

function labelOf(hex) {
	return hex.q + "." + String(30 - hex.r).padStart(2, "0")
}

function turnDay(turn, scenario) {
	return turnsFor(scenario).find(t => t.turn === turn) || null
}

function reinforcementsFor(side, turn, scenario) {
	return reinforcementsForAll(scenario).filter(r => r.side === side && r.turn === turn)
}

function replacementValues(side, kind, die) {
	const row = REPLACEMENTS.find(r => r.side === side && r.kind === kind)
	return row ? row.values[die - 1] : 0
}

module.exports = {
	DATA, FORMATIONS, UNITS, UNIT_BY_KEY, FORMATION_BY_KEY,
	TERRAIN_TYPES, TERRAIN, EDGES, ROADS, MARKS, TURNS,
	REINFORCEMENTS, REPLACEMENTS, SETUP, GEOM, ENTRY_ZONES, SUPPLY_SOURCES,
	SCENARIOS, DEFAULT_SCENARIO, scenarioData, turnsFor, reinforcementsForAll, setupFor, destroyedFor, colsFor, labelOf,
	unit, formation, formationsOfSide, unitsOfFormation,
	face, maxSteps, supportFaceOf, dutyFaceOf, deployFaceOf, supportDisplayFace,
	moveFaceOf, isAlwaysSupport, canBeSupport, canUseArmorSupport, replaceKind,
	armorBucket, defaultSupport, commandOf, terrainOf, typeOf, markList,
	pairKey, edgeTypes, roadTypes, turnDay, reinforcementsFor, replacementValues,
}
