"use strict"

const H = require('./hex.js')
const D = require('./data.js')
const S = require('./state.js')

const VICTORY_LABELS = new Set(["9.22", "10.21", "10.11", "27.11", "30.13", "2.17", "24.05", "22.04", "8.06"])

// Port of FieldRules.cs. A FieldRules instance is a per-side snapshot of
// movement/ZOC/supply relationships for the current state.
class FieldRules {
	constructor(state, side, positions) {
		this.state = state
		this.side = side
		this.victoryOwners = new Map()
		this.map = {
			cells: new Map(),
			types: D.TERRAIN_TYPES,
			edges: D.EDGES,
			roads: D.ROADS,
			marks: D.MARKS,
		}
		const maxCols = state.cols || 31
		for (const label of Object.keys(D.TERRAIN)) {
			const hex = H.fromLabel(label)
			if (hex && hex.q <= maxCols) this.map.cells.set(label, { hex, terrain: D.TERRAIN[label], marks: D.MARKS[label] || [] })
		}

		this.friendly = new Set()
		this.enemy = new Set()
		this.enemyBlockingPaths = new Set()
		this.enemyZoc = new Set()
		this.enemyArmorZoc = new Set()

		const list = positions || state.pieces
		const stacked = new Set()
		if (positions) {
			const counts = new Map()
			for (const p of list) {
				const k = H.key(p.q, p.r)
				counts.set(k, (counts.get(k) || 0) + 1)
			}
			for (const [k, n] of counts)
				if (n > 1) stacked.add(k)
		}
		for (const piece of list) {
			const unit = D.unit(piece.unit)
			if (!unit || unit.kind === "炮兵资产")
				continue
			const label = H.label(piece.q, piece.r)
			const k = H.key(piece.q, piece.r)
			if (VICTORY_LABELS.has(label))
				this.victoryOwners.set(k, unit.side)
			if (unit.side === side) {
				this.friendly.add(k)
				continue
			}
			this.enemy.add(k)
			if (state.screening.includes(unit.key) && (!positions || !stacked.has(k)))
				continue
			this.enemyBlockingPaths.add(k)
			const face = D.face(unit, piece.face)
			if (unit.kind !== "战斗单位" || face.armorType === "无备")
				continue
			for (const n of H.neighbors(piece)) {
				const nk = H.key(n.q, n.r)
				this.enemyZoc.add(nk)
				if (face.armor > 0) this.enemyArmorZoc.add(nk)
			}
		}
	}

	hq(f) {
		return this.counter(f, "指挥所")
	}

	trains(f) {
		return this.counter(f, "保障队")
	}

	counter(f, kind) {
		if (!f) return null
		const unit = D.unitsOfFormation(f.side, f.id).find(u => u.kind === kind)
		if (!unit) return null
		return this.state.pieces.find(p => p.unit === unit.key) || null
	}

	static movement(face) {
		if (face.moveType === "徒步" || face.moveType === "战术")
			return face.moveType
		return "卡车"
	}

	canOccupy(hex, movement) {
		if (!hex) return false
		if (this.enemy.has(H.key(hex.q, hex.r))) return false
		const type = D.typeOf(hex)
		if (!type) return false
		const text = movement === "战术" ? type.tac : movement === "徒步" ? type.leg : type.truck
		if (text !== "P") return true
		return H.neighbors(hex).some(next => this.passes(next, hex, movement))
	}

	canRetreatTo(hex, movement) {
		if (!this.canOccupy(hex, movement)) return false
		return H.neighbors(hex).some(from => {
			const type = D.typeOf(from)
			return type && this.passes(from, hex, movement)
		})
	}

	road(from, to, tracks) {
		const edges = D.edgeTypes(from, to)
		if (edges && edges.includes("渡口")) return true
		const types = D.roadTypes(from, to)
		if (!types) return false
		return types.some(r => r === "主要道路" || r === "次要道路" || (tracks && r === "小路"))
	}

	passes(from, to, movement) {
		const type = D.typeOf(to)
		if (!type) return false
		const key = H.pairKey(H.label(from.q, from.r), H.label(to.q, to.r))
		const edge = D.EDGES[key]
		const roads = D.ROADS[key]
		if (edge && (edge.includes("渡口") || edge.includes("公路桥") || edge.includes("铁路桥")))
			return true
		if (edge && edge.includes("水域障碍"))
			return false
		if (roads && roads.some(r => r === "主要道路" || r === "次要道路" || r === "小路" || r === "铁路"))
			return true
		if (edge && movement !== "徒步" && edge.includes("河流"))
			return false
		return (movement === "战术" ? type.tac : movement === "徒步" ? type.leg : type.truck) !== "P"
	}

	safePath(from, hq, f, movement) {
		if (!from || this.enemyBlockingPaths.has(H.key(from.q, from.r))) return false
		if (this.isMapEdge(from) || !f) return true
		if (!hq) return false
		if (H.distance(from, hq) <= 1) return true
		const blocked = movement === "战术" ? this.enemyArmorZoc : this.enemyZoc
		const safe = h => !this.enemyBlockingPaths.has(H.key(h.q, h.r)) && (!blocked.has(H.key(h.q, h.r)) || this.friendly.has(H.key(h.q, h.r)))
		if (this.canOccupy(from, movement) && safe(from)) {
			const path = this.findPath(from, h => H.distance(h, hq) === 0,
				(a, b) => safe(b) && this.passes(a, b, movement) && (H.distance(a, from) !== 0 || this.passes(b, a, movement)),
				f.radius + 4)
			return path.length > 0
		}
		return false
	}

	static outsideCommand(piece, hq, f) {
		if (f && f.hasHq) {
			if (hq) return H.distance(piece, hq) > f.radius
			return true
		}
		return false
	}

	nearHq(f, unit, faceIndex) {
		const hq = this.hq(f)
		if (!hq) return []
		const movement = FieldRules.movement(D.face(unit, faceIndex))
		return [hq].concat(H.neighbors(hq)).filter(h => this.canOccupy(h, movement))
	}

	assembly(f, unit) {
		const hq = this.hq(f)
		const moveFace = D.face(unit, D.moveFaceOf(unit))
		if (!hq || moveFace.move <= 0 || D.isAlwaysSupport(unit)) return []
		const movement = FieldRules.movement(moveFace)
		return Array.from(this.map.cells.values())
			.map(c => c.hex)
			.filter(h => H.distance(h, hq) <= 5
				&& !this.enemyArmorZoc.has(H.key(h.q, h.r))
				&& this.canOccupy(h, movement)
				&& H.neighbors(h).some(n => this.map.cells.has(H.label(n.q, n.r)) && this.passes(n, h, movement))
				&& this.safePath(h, hq, f, "卡车"))
			.sort((a, b) => H.distance(a, hq) - H.distance(b, hq) || a.r - b.r || a.q - b.q)
	}

	isMapEdge(hex) {
		for (let dir = 0; dir < 6; dir++) {
			const n = H.neighbor(hex.q, hex.r, dir)
			if (!H.onBoard(n.q, n.r) || !this.map.cells.has(H.label(n.q, n.r)))
				return true
		}
		return false
	}

	occupiedByEnemy(hex) {
		return this.enemy.has(H.key(hex.q, hex.r))
	}

	static atEdge(hex, edge) {
		switch (edge) {
		case "北侧": return hex.r === 1
		case "南侧": return hex.r === 48
		case "西侧": return hex.q === 0
		case "东侧": return H.label(hex.q, hex.r).endsWith(".27")
		default: return false
		}
	}

	mark(hex, mark) {
		return (D.MARKS[H.label(hex.q, hex.r)] || []).includes(mark)
	}

	completeMsr(f) {
		return this.currentSupply(f) != null
	}

	currentSupply(f) {
		const hq = this.hq(f)
		const trains = this.trains(f)
		if (!hq || !trains) return null
		const status = S.formationState(this.state, f)
		if (status.routePending) return null
		if (!status.supplyRoute.length)
			return this.supplyOptions(f, hq, trains, false)[0] || null
		return this.validateSupply(f, hq, trains, status.supplyRoute.map(H.fromLabel).filter(Boolean))
	}

	legalSupplyHex(f, h, hq) {
		if (!h || !this.map.cells.has(H.label(h.q, h.r)) || this.enemyBlockingPaths.has(H.key(h.q, h.r)))
			return false
		if (VICTORY_LABELS.has(H.label(h.q, h.r)) && !this.holdsVictoryHex(h))
			return false
		if (this.enemyZoc.has(H.key(h.q, h.r))) {
			if (H.distance(h, hq) === 0) {
				return this.state.pieces.some(p => H.distance(p, h) === 0
					&& p.unit !== f.key + "|HQ"
					&& D.unit(p.unit) && D.unit(p.unit).side === this.side)
			}
			return false
		}
		return true
	}

	holdsVictoryHex(hex) {
		const key = H.key(hex.q, hex.r)
		if (this.victoryOwners.has(key)) return this.victoryOwners.get(key) === this.side
		const label = H.label(hex.q, hex.r)
		const control = this.state.control || {}
		const owner = Object.prototype.hasOwnProperty.call(control, label)
			? control[label]
			: "Axis"
		return owner === this.side
	}

	legalHqRetreatHex(f, h) {
		return this.legalSupplyHex(f, h, h)
	}

	supplyRoad(f, a, b, trains, tracks) {
		return this.road(a, b, tracks)
	}

	toSource(f, hq, trains, avoid) {
		const goalMark = this.side + "补给源"
		return this.findPath(trains, h => this.mark(h, goalMark),
			(a, b) => this.legalSupplyHex(f, b, hq) && !avoid.has(H.key(b.q, b.r)) && this.supplyRoad(f, a, b, trains, false),
			Infinity)
	}

	canSupply(f, hq, trains, remember) {
		const options = this.supplyOptions(f, hq, trains, remember)
		if (!options.length) return false
		if (remember) this.setSupply(f, options[0])
		return true
	}

	setSupply(f, plan) {
		const status = S.formationState(this.state, f)
		status.supplyRoute = plan.head.map(h => H.label(h.q, h.r))
		status.lastSupplySource = plan.tail.length ? H.label(plan.tail[plan.tail.length - 1].q, plan.tail[plan.tail.length - 1].r) : null
		status.routeDeferred = false
		status.routePending = false
	}

	supplyHeadIntact(f, hq, trains) {
		const status = S.formationState(this.state, f)
		return this.legalSupplyHead(f, hq, trains, status.supplyRoute.map(H.fromLabel).filter(Boolean))
	}

	legalSupplyHead(f, hq, trains, head) {
		if (!head.length || H.distance(hq, head[0]) !== 0 || H.distance(trains, head[head.length - 1]) !== 0)
			return false
		if (!head.every(h => this.legalSupplyHex(f, h, hq))) return false
		for (let i = 0; i + 1 < head.length; i++) {
			const a = head[i], b = head[i + 1]
			if (H.distance(a, b) !== 1 || !this.supplyRoad(f, a, b, trains, true))
				return false
		}
		return true
	}

	validateSupply(f, hq, trains, head) {
		if (!this.legalSupplyHead(f, hq, trains, head)) return null
		const avoid = new Set(head.slice(0, head.length - 1).map(h => H.key(h.q, h.r)))
		let tail = this.toSource(f, hq, trains, avoid)
		const usedAvoid = tail.length === 0
		if (tail.length === 0) tail = this.toSource(f, hq, trains, new Set())
		if (tail.length === 0) return null
		let track = false
		for (let i = 0; i + 1 < head.length; i++) {
			const a = head[i], b = head[i + 1]
			if (!this.road(a, b, false) && this.road(a, b, true)) track = true
		}
		const optimal = !usedAvoid && ((head.length >= 5 && head.length <= 15)
			|| (H.distance(hq, trains) <= 15 && (D.MARKS[H.label(trains.q, trains.r)] || []).some(m => m.startsWith("入场区 "))))
		return { head, tail, track, optimal }
	}

	sharedSupply(f) {
		const result = new Set()
		for (const other of D.formationsOfSide(f.side)) {
			if (!other.hasHq || other.key === f.key) continue
			const status = this.state.formations.find(s => s.key === other.key)
			if (!status || status.routePending || !status.supplyRoute.length) continue
			const plan = this.currentSupply(D.formation(other.key))
			if (plan) for (const h of plan.head) result.add(H.key(h.q, h.r))
		}
		return result
	}

	supplyOptions(f, hq, trains, rank = true) {
		const results = []
		if (!f || !this.legalSupplyHex(f, hq, hq) || !this.legalSupplyHex(f, trains, hq)
			|| this.toSource(f, hq, trains, new Set()).length === 0)
			return results
		const shared = rank ? this.sharedSupply(f) : new Set()
		const keys = new Set()
		const trackModes = rank ? [false, true] : [true]
		const sharedModes = rank ? [false, true] : [true]
		for (const includeTracks of trackModes) {
			for (const includeShared of sharedModes) {
				if (!includeShared && (shared.has(H.key(hq.q, hq.r)) || shared.has(H.key(trains.q, trains.r))))
					continue
				const allows = (a, b) => this.legalSupplyHex(f, b, hq)
					&& (includeShared || !shared.has(H.key(b.q, b.r)))
					&& this.supplyRoad(f, a, b, trains, includeTracks)
				const path = this.findPath(hq, h => H.distance(h, trains) === 0, allows, Infinity)
				this.storeSupply(f, hq, trains, path, keys, results)
				if (rank && path.length && path.length <= 15 && H.distance(hq, trains) !== 0) {
					const budget = { left: 12000 }
					this.findOptimal(f, hq, trains, allows, [hq], keys, results, budget)
				}
			}
		}
		if (rank && results.length === 1) {
			const head = results[0].head
			for (let i = 1; i < head.length && results.length < 16; i++) {
				const from = head[i - 1], to = head[i]
				const path = this.findPath(hq, h => H.distance(h, trains) === 0,
					(a, b) => this.legalSupplyHex(f, b, hq) && this.supplyRoad(f, a, b, trains, true)
						&& (H.distance(a, from) !== 0 || H.distance(b, to) !== 0)
						&& (H.distance(a, to) !== 0 || H.distance(b, from) !== 0),
					Infinity)
				this.storeSupply(f, hq, trains, path, keys, results)
			}
		}
		const trackCost = this.state.weather === "雨" ? 2 : 1
		return results
			.sort((p, q) => {
				const pa = (p.optimal ? 1 : 0) - (p.track ? trackCost : 0) - (p.head.some(h => shared.has(H.key(h.q, h.r))) ? 1 : 0)
				const qa = (q.optimal ? 1 : 0) - (q.track ? trackCost : 0) - (q.head.some(h => shared.has(H.key(h.q, h.r))) ? 1 : 0)
				return qa - pa
					|| Number(p.track) - Number(q.track)
					|| Number(p.head.some(h => shared.has(H.key(h.q, h.r)))) - Number(q.head.some(h => shared.has(H.key(h.q, h.r))))
					|| (p.head.length + p.tail.length) - (q.head.length + q.tail.length)
			})
			.slice(0, 16)
	}

	storeSupply(f, hq, trains, head, keys, results) {
		if (!head.length) return
		const key = head.map(h => H.label(h.q, h.r)).join("|")
		if (keys.has(key)) return
		keys.add(key)
		const plan = this.validateSupply(f, hq, trains, head)
		if (plan) results.push(plan)
	}

	findOptimal(f, hq, trains, edges, path, keys, results, budget) {
		const hex = path[path.length - 1]
		budget.left--
		if (budget.left <= 0 || path.length + H.distance(hex, trains) > 15)
			return
		if (H.distance(hex, trains) === 0) {
			if (path.length >= 5) this.storeSupply(f, hq, trains, path.slice(), keys, results)
			return
		}
		const candidates = H.neighbors(hex).sort((a, b) => H.distance(a, trains) - H.distance(b, trains))
		for (const next of candidates) {
			if (budget.left <= 0) break
			if (path.some(h => H.distance(h, next) === 0)) continue
			if (!edges(hex, next)) continue
			path.push(next)
			this.findOptimal(f, hq, trains, edges, path, keys, results, budget)
			path.pop()
		}
	}

	findPath(start, goal, allows, limit) {
		const parent = new Map()
		const startKey = H.key(start.q, start.r)
		parent.set(startKey, null)
		const queue = [{ hex: start, depth: 0 }]
		let head = 0
		while (head < queue.length) {
			const { hex, depth } = queue[head++]
			if (goal(hex)) {
				const path = []
				let key = H.key(hex.q, hex.r)
				while (key) {
					const [q, r] = key.split(",").map(Number)
					path.push({ q, r })
					key = parent.get(key)
				}
				return path.reverse()
			}
			if (depth >= limit) continue
			for (const next of H.neighbors(hex)) {
				const nk = H.key(next.q, next.r)
				if (parent.has(nk) || !allows(hex, next)) continue
				parent.set(nk, H.key(hex.q, hex.r))
				queue.push({ hex: next, depth: depth + 1 })
			}
		}
		return []
	}
}

function isFourthArmored(f) {
	if (!f) return false
	const key = f.side + "|" + f.id
	return key === "Allied|CCA4" || key === "Allied|CCB4" || key === "Allied|CCR4"
}

function buddies(a, b) {
	if (a === b) return false
	if ((a === "Axis|11Pz" && b.startsWith("Axis|")) || (b === "Axis|11Pz" && a.startsWith("Axis|"))) return true
	if ((a === "Allied|1Tk" && b === "Allied|333Rfl") || (b === "Allied|1Tk" && a === "Allied|333Rfl")) return true
	return false
}

module.exports = { FieldRules, isFourthArmored, buddies }
