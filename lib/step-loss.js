"use strict"

// Port of StepLoss.cs: record combat-unit step losses for the loss statistics.
const D = require('./data.js')
const S = require('./state.js')

function formationKeyOf(state, unit) {
	if (unit.formation !== "独立") return unit.side + "|" + unit.formation
	for (const status of state.formations || []) {
		if (status.attached && status.attached.includes(unit.key)) return status.key
	}
	return unit.side + "|独立"
}

function record(state, unit, steps, manual) {
	if (!state || !unit || steps <= 0 || unit.kind !== "战斗单位") return
	if (!Array.isArray(state.losses)) {
		state.losses = []
		if (state.lossHistoryFrom == null) state.lossHistoryFrom = Math.max(1, state.turn || 1)
	}
	state.losses.push({
		turn: state.turn || 1,
		side: unit.side,
		formation: formationKeyOf(state, unit),
		unit: unit.key,
		steps,
		manualElimination: !!manual,
	})
}

function removeLastManual(state, unitKey) {
	if (!state || !Array.isArray(state.losses)) return false
	for (let i = state.losses.length - 1; i >= 0; i--) {
		const loss = state.losses[i]
		if (loss.unit === unitKey && loss.manualElimination) {
			state.losses.splice(i, 1)
			return true
		}
	}
	return false
}

module.exports = { record, removeLastManual, formationKeyOf }
