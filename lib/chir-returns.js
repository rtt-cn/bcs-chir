"use strict"

// Port of ChirReturns.cs: certain Soviet anti-tank units return as 1-step
// reinforcements at their formation HQ after a d6-turn delay.
const S = require('./state.js')
const D = require('./data.js')

function isReturningType(unit) {
	if (!unit || unit.side !== "Allied") return false
	if (!D.isAlwaysSupport(unit) && unit.key !== "Allied|1Tk|33" && unit.key !== "Allied|1Tk|481")
		return unit.key === "Allied|7Tk|150"
	return true
}

function schedule(state, unit) {
	if (!state || !unit || !isReturningType(unit)) return false
	if (!state.atReturns) state.atReturns = {}
	if (Object.prototype.hasOwnProperty.call(state.atReturns, unit.key)) return false
	const roll = S.die(state)
	state.atReturns[unit.key] = state.turn + roll
	state.enteredReinforcements = state.enteredReinforcements.filter(key => key !== unit.key)
	delete state.arrivalSteps[unit.key]
	S.log(state, unit.display + " 回归骰 " + roll + "，第 " + (state.turn + roll) + " 回合以1兵力增援原编队")
	return true
}

module.exports = { isReturningType, schedule }
