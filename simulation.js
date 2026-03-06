const canvas = document.getElementById('simCanvas');
const ctx = canvas.getContext('2d');

const ui = {
  carSpawn: document.getElementById('carSpawn'),
  bikeSpawn: document.getElementById('bikeSpawn'),
  riskWeight: document.getElementById('riskWeight'),
  carSpawnVal: document.getElementById('carSpawnVal'),
  bikeSpawnVal: document.getElementById('bikeSpawnVal'),
  riskWeightVal: document.getElementById('riskWeightVal'),
  toggleBtn: document.getElementById('toggleBtn'),
  resetBtn: document.getElementById('resetBtn'),
  carCount: document.getElementById('carCount'),
  bikeCount: document.getElementById('bikeCount'),
  avgSpeed: document.getElementById('avgSpeed'),
  avgRisk: document.getElementById('avgRisk'),
};

const LANE_WIDTH = 18;
const ROAD_HALF = 72;
const INTERSECTION_HALF = 92;
const WORLD_BOUND = 470;

const VEHICLE_TYPES = {
  car: { length: 9, width: 5.2, maxSpeed: 17, accel: 2.5, decel: 4.8, color: '#f8fafc', minGap: 4, headway: 1.2 },
  bike: { length: 5.2, width: 2.4, maxSpeed: 8.2, accel: 1.5, decel: 2.5, color: '#22d3ee', minGap: 2.2, headway: 1.0 },
};

const DIRECTIONS = ['E', 'W', 'N', 'S'];

function randRange(a, b) {
  return a + Math.random() * (b - a);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function gaussianRisk(distance, sigma) {
  return Math.exp(-(distance * distance) / (2 * sigma * sigma));
}

class Vehicle {
  constructor(id, type, dir, laneIndex, route) {
    this.id = id;
    this.type = type;
    this.dir = dir;
    this.laneIndex = laneIndex;
    this.route = route;

    const spec = VEHICLE_TYPES[type];
    this.length = spec.length;
    this.width = spec.width;
    this.maxSpeed = spec.maxSpeed * randRange(0.85, 1.1);
    this.accel = spec.accel;
    this.decel = spec.decel;
    this.minGap = spec.minGap;
    this.headway = spec.headway;

    this.s = -WORLD_BOUND + randRange(-20, 0);
    this.speed = randRange(2.0, this.maxSpeed * 0.5);
    this.a = 0;
    this.risk = 0;
    this.laneChangeCooldown = randRange(0, 2);
    this.targetLane = laneIndex;
    this.color = spec.color;
  }
}

class Simulation {
  constructor() {
    this.vehicles = [];
    this.time = 0;
    this.running = true;
    this.nextId = 1;
    this.spawnAcc = { car: 0, bike: 0 };
    this.params = {
      carSpawn: parseFloat(ui.carSpawn.value),
      bikeSpawn: parseFloat(ui.bikeSpawn.value),
      riskWeight: parseFloat(ui.riskWeight.value),
    };
  }

  reset() {
    this.vehicles = [];
    this.time = 0;
    this.nextId = 1;
    this.spawnAcc = { car: 0, bike: 0 };
  }

  laneCenter(type, laneIndex) {
    if (type === 'bike') {
      return 9;
    }
    return 9 + LANE_WIDTH * (laneIndex + 1);
  }

  localToWorld(dir, s, lateral) {
    switch (dir) {
      case 'E':
        return { x: s, y: -lateral, heading: 0 };
      case 'W':
        return { x: -s, y: lateral, heading: Math.PI };
      case 'N':
        return { x: -lateral, y: s, heading: Math.PI / 2 };
      default:
        return { x: lateral, y: -s, heading: -Math.PI / 2 };
    }
  }

  spawnVehicles(dt) {
    this.spawnAcc.car += this.params.carSpawn * dt * 4;
    this.spawnAcc.bike += this.params.bikeSpawn * dt * 4;

    while (this.spawnAcc.car >= 1) {
      this.spawnAcc.car -= 1;
      const dir = DIRECTIONS[Math.floor(Math.random() * DIRECTIONS.length)];
      const laneIndex = Math.floor(Math.random() * 3);
      const routePick = Math.random();
      const route = routePick < 0.6 ? 'straight' : routePick < 0.8 ? 'left' : 'right';
      const v = new Vehicle(this.nextId++, 'car', dir, laneIndex, route);
      if (!this.isSpawnBlocked(v)) this.vehicles.push(v);
    }

    while (this.spawnAcc.bike >= 1) {
      this.spawnAcc.bike -= 1;
      const dir = DIRECTIONS[Math.floor(Math.random() * DIRECTIONS.length)];
      const v = new Vehicle(this.nextId++, 'bike', dir, 0, 'straight');
      if (!this.isSpawnBlocked(v)) this.vehicles.push(v);
    }
  }

  isSpawnBlocked(candidate) {
    const cLat = this.laneCenter(candidate.type, candidate.laneIndex);
    return this.vehicles.some((v) =>
      v.dir === candidate.dir &&
      v.type === candidate.type &&
      Math.abs(this.laneCenter(v.type, v.laneIndex) - cLat) < 2 &&
      Math.abs(v.s - candidate.s) < 22,
    );
  }

  getLeader(vehicle, laneIndex = vehicle.laneIndex) {
    let leader = null;
    let minGap = Infinity;
    for (const other of this.vehicles) {
      if (other === vehicle) continue;
      if (other.dir !== vehicle.dir) continue;
      if (other.type !== vehicle.type && vehicle.type === 'bike') continue;
      if (Math.abs(this.laneCenter(other.type, other.laneIndex) - this.laneCenter(vehicle.type, laneIndex)) > LANE_WIDTH * 0.55) continue;
      const gap = other.s - vehicle.s - (other.length + vehicle.length) * 0.5;
      if (gap > 0 && gap < minGap) {
        minGap = gap;
        leader = other;
      }
    }
    return { leader, gap: minGap };
  }

  conflictRisk(vehicle) {
    const lat = this.laneCenter(vehicle.type, vehicle.laneIndex);
    const world = this.localToWorld(vehicle.dir, vehicle.s, lat);
    let risk = gaussianRisk(Math.hypot(world.x, world.y), 85) * 0.7;

    for (const other of this.vehicles) {
      if (other === vehicle) continue;
      const oLat = this.laneCenter(other.type, other.laneIndex);
      const oWorld = this.localToWorld(other.dir, other.s, oLat);
      const d = Math.hypot(world.x - oWorld.x, world.y - oWorld.y);
      if (d > 120) continue;

      const relDir = vehicle.dir === other.dir ? 0 : 1;
      const ttc = d / (vehicle.speed + other.speed + 0.1);
      const ttcFactor = 1 / (0.3 + ttc);
      risk += gaussianRisk(d, 22) * (1 + relDir * 0.9) * ttcFactor;
    }

    if (vehicle.type === 'bike') {
      risk *= 0.72;
    }
    return risk;
  }

  shouldYield(vehicle) {
    if (Math.abs(vehicle.s) > INTERSECTION_HALF + 10) return false;
    const myLat = this.laneCenter(vehicle.type, vehicle.laneIndex);
    const myPos = this.localToWorld(vehicle.dir, vehicle.s, myLat);

    for (const other of this.vehicles) {
      if (other === vehicle) continue;
      if (other.dir === vehicle.dir) continue;
      const oLat = this.laneCenter(other.type, other.laneIndex);
      const oPos = this.localToWorld(other.dir, other.s, oLat);
      const d = Math.hypot(myPos.x - oPos.x, myPos.y - oPos.y);
      if (d < 18 && other.speed > vehicle.speed - 0.6) {
        return true;
      }
    }
    return false;
  }

  evaluateLaneChange(vehicle) {
    if (vehicle.type !== 'car') return vehicle.laneIndex;
    if (vehicle.laneChangeCooldown > 0 || vehicle.s > -30 || vehicle.s < -260) return vehicle.laneIndex;

    const currentLeader = this.getLeader(vehicle, vehicle.laneIndex);
    const curGap = currentLeader.gap;
    const candidates = [vehicle.laneIndex - 1, vehicle.laneIndex + 1].filter((i) => i >= 0 && i <= 2);
    let bestLane = vehicle.laneIndex;
    let bestGain = 0;

    for (const lane of candidates) {
      const ahead = this.getLeader(vehicle, lane);
      if (ahead.gap < 8) continue;

      let backSafe = true;
      for (const other of this.vehicles) {
        if (other === vehicle || other.dir !== vehicle.dir || other.type !== 'car') continue;
        if (other.laneIndex !== lane) continue;
        const gapBack = vehicle.s - other.s - (vehicle.length + other.length) * 0.5;
        if (gapBack > 0 && gapBack < 10 + other.speed * 0.8) {
          backSafe = false;
          break;
        }
      }
      if (!backSafe) continue;

      const gain = (Math.min(ahead.gap, 60) - Math.min(curGap, 60)) - 4;
      const laneBias = (lane === 1 ? 1.5 : 0);
      const totalGain = gain + laneBias;
      if (totalGain > bestGain) {
        bestGain = totalGain;
        bestLane = lane;
      }
    }

    if (bestLane !== vehicle.laneIndex) {
      vehicle.laneChangeCooldown = randRange(2.2, 4.5);
    }
    return bestLane;
  }

  updateVehicle(vehicle, dt) {
    vehicle.laneChangeCooldown = Math.max(0, vehicle.laneChangeCooldown - dt);
    vehicle.laneIndex = this.evaluateLaneChange(vehicle);

    const { leader, gap } = this.getLeader(vehicle);
    const dv = leader ? vehicle.speed - leader.speed : 0;
    const desiredGap = vehicle.minGap + vehicle.speed * vehicle.headway + (vehicle.speed * dv) / (2 * Math.sqrt(vehicle.accel * vehicle.decel));

    const freeRoadTerm = Math.pow(vehicle.speed / vehicle.maxSpeed, 4);
    const followTerm = leader ? Math.pow(desiredGap / Math.max(0.1, gap), 2) : 0;

    const baseAcc = vehicle.accel * (1 - freeRoadTerm - followTerm);
    const risk = this.conflictRisk(vehicle);
    vehicle.risk = risk;

    const yieldPenalty = this.shouldYield(vehicle) ? 2.5 : 0;
    const riskPenalty = this.params.riskWeight * risk;
    vehicle.a = clamp(baseAcc - riskPenalty - yieldPenalty, -vehicle.decel, vehicle.accel);

    vehicle.speed = clamp(vehicle.speed + vehicle.a * dt, 0, vehicle.maxSpeed);
    vehicle.s += vehicle.speed * dt;
  }

  step(dt) {
    this.time += dt;
    this.spawnVehicles(dt);

    for (const v of this.vehicles) {
      this.updateVehicle(v, dt);
    }

    this.vehicles = this.vehicles.filter((v) => v.s < WORLD_BOUND + 40);
  }

  drawRoad() {
    ctx.fillStyle = '#475569';
    ctx.fillRect(0, canvas.height / 2 - ROAD_HALF, canvas.width, ROAD_HALF * 2);
    ctx.fillRect(canvas.width / 2 - ROAD_HALF, 0, ROAD_HALF * 2, canvas.height);

    ctx.fillStyle = 'rgba(239, 68, 68, 0.18)';
    ctx.fillRect(canvas.width / 2 - INTERSECTION_HALF, canvas.height / 2 - INTERSECTION_HALF, INTERSECTION_HALF * 2, INTERSECTION_HALF * 2);

    ctx.strokeStyle = 'rgba(226, 232, 240, 0.55)';
    ctx.lineWidth = 1;

    for (let i = 1; i < 4; i++) {
      const off = 9 + i * LANE_WIDTH;
      ctx.setLineDash([10, 10]);
      ctx.beginPath();
      ctx.moveTo(0, canvas.height / 2 - off);
      ctx.lineTo(canvas.width, canvas.height / 2 - off);
      ctx.moveTo(0, canvas.height / 2 + off);
      ctx.lineTo(canvas.width, canvas.height / 2 + off);
      ctx.moveTo(canvas.width / 2 - off, 0);
      ctx.lineTo(canvas.width / 2 - off, canvas.height);
      ctx.moveTo(canvas.width / 2 + off, 0);
      ctx.lineTo(canvas.width / 2 + off, canvas.height);
      ctx.stroke();
    }

    ctx.setLineDash([]);
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.85)';
    ctx.lineWidth = 2;

    const bikeOff = 9;
    ctx.beginPath();
    ctx.moveTo(0, canvas.height / 2 - bikeOff);
    ctx.lineTo(canvas.width, canvas.height / 2 - bikeOff);
    ctx.moveTo(0, canvas.height / 2 + bikeOff);
    ctx.lineTo(canvas.width, canvas.height / 2 + bikeOff);
    ctx.moveTo(canvas.width / 2 - bikeOff, 0);
    ctx.lineTo(canvas.width / 2 - bikeOff, canvas.height);
    ctx.moveTo(canvas.width / 2 + bikeOff, 0);
    ctx.lineTo(canvas.width / 2 + bikeOff, canvas.height);
    ctx.stroke();
  }

  drawRiskHeat() {
    const grid = 28;
    for (let x = 0; x < canvas.width; x += grid) {
      for (let y = 0; y < canvas.height; y += grid) {
        const wx = x - canvas.width / 2;
        const wy = y - canvas.height / 2;
        let risk = gaussianRisk(Math.hypot(wx, wy), 95) * 0.5;
        for (const v of this.vehicles) {
          const lat = this.laneCenter(v.type, v.laneIndex);
          const pos = this.localToWorld(v.dir, v.s, lat);
          const d = Math.hypot(wx - pos.x, wy - pos.y);
          if (d < 90) risk += gaussianRisk(d, 20) * (v.type === 'bike' ? 0.45 : 0.8);
        }
        if (risk < 0.25) continue;
        const alpha = clamp(risk * 0.11, 0, 0.4);
        ctx.fillStyle = `rgba(239, 68, 68, ${alpha})`;
        ctx.fillRect(x, y, grid, grid);
      }
    }
  }

  drawVehicles() {
    for (const v of this.vehicles) {
      const lat = this.laneCenter(v.type, v.laneIndex);
      const p = this.localToWorld(v.dir, v.s, lat);
      const cx = canvas.width / 2 + p.x;
      const cy = canvas.height / 2 + p.y;

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(p.heading);
      ctx.fillStyle = v.color;
      ctx.globalAlpha = v.type === 'bike' ? 0.9 : 1;
      ctx.fillRect(-v.length * 0.5, -v.width * 0.5, v.length, v.width);

      const heat = clamp(v.risk / 2.5, 0, 1);
      ctx.fillStyle = `rgba(239, 68, 68, ${0.2 + heat * 0.55})`;
      ctx.fillRect(-v.length * 0.45, -v.width * 0.45, v.length * 0.9, v.width * 0.25);
      ctx.restore();
    }
  }

  draw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    this.drawRoad();
    this.drawRiskHeat();
    this.drawVehicles();

    const cars = this.vehicles.filter((v) => v.type === 'car');
    const bikes = this.vehicles.filter((v) => v.type === 'bike');
    const avgSpeed = this.vehicles.length
      ? this.vehicles.reduce((acc, v) => acc + v.speed, 0) / this.vehicles.length
      : 0;
    const avgRisk = this.vehicles.length
      ? this.vehicles.reduce((acc, v) => acc + v.risk, 0) / this.vehicles.length
      : 0;

    ui.carCount.textContent = String(cars.length);
    ui.bikeCount.textContent = String(bikes.length);
    ui.avgSpeed.textContent = avgSpeed.toFixed(2);
    ui.avgRisk.textContent = avgRisk.toFixed(3);
  }
}

const sim = new Simulation();

function syncParamLabels() {
  ui.carSpawnVal.textContent = ui.carSpawn.value;
  ui.bikeSpawnVal.textContent = ui.bikeSpawn.value;
  ui.riskWeightVal.textContent = ui.riskWeight.value;
}

for (const key of ['carSpawn', 'bikeSpawn', 'riskWeight']) {
  ui[key].addEventListener('input', () => {
    sim.params[key] = parseFloat(ui[key].value);
    syncParamLabels();
  });
}

ui.toggleBtn.addEventListener('click', () => {
  sim.running = !sim.running;
  ui.toggleBtn.textContent = sim.running ? '暂停' : '继续';
});

ui.resetBtn.addEventListener('click', () => {
  sim.reset();
});

syncParamLabels();

let last = performance.now();
function animate(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;

  if (sim.running) {
    sim.step(dt);
  }
  sim.draw();
  requestAnimationFrame(animate);
}

requestAnimationFrame(animate);
