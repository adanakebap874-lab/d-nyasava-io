const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

const COLS = 100;
const ROWS = 55;
const MAX_ENTITIES = 70;

function createWorldMap() {
  const terrain = Array(ROWS).fill().map(() => Array(COLS).fill(0));
  const continents = [
    { x1: 10, y1: 10, x2: 28, y2: 28, fert: 2 },
    { x1: 22, y1: 30, x2: 34, y2: 50, fert: 3 },
    { x1: 44, y1: 8,  x2: 58, y2: 20, fert: 3 },
    { x1: 44, y1: 22, x2: 60, y2: 46, fert: 1 },
    { x1: 59, y1: 8,  x2: 88, y2: 32, fert: 2 },
    { x1: 76, y1: 38, x2: 90, y2: 48, fert: 1 }
  ];

  continents.forEach(c => {
    for (let y = c.y1; y <= c.y2; y++) {
      for (let x = c.x1; x <= c.x2; x++) {
        const edge = (x === c.x1 || x === c.x2 || y === c.y1 || y === c.y2);
        if (!edge || Math.random() > 0.35) {
          terrain[y][x] = c.fert;
        }
      }
    }
  });
  return terrain;
}

function createRoom(mode) {
  const terrain = createWorldMap();
  const owner = Array(ROWS).fill().map(() => Array(COLS).fill(0));
  return { mode, terrain, owner, entities: {} };
}

const rooms = {
  ffa: createRoom('ffa'),
  team: createRoom('team')
};

const TEAM_COLORS = { 1: '#e74c3c', 2: '#3498db' };

function getRandomColor() {
  const hue = Math.floor(Math.random() * 360);
  return `hsl(${hue}, 75%, 50%)`;
}

function spawnEntity(room, id, name, isBot) {
  let sx = 0, sy = 0, tries = 0;
  do {
    sx = Math.floor(Math.random() * COLS);
    sy = Math.floor(Math.random() * ROWS);
    tries++;
  } while ((room.terrain[sy][sx] === 0 || room.owner[sy][sx] !== 0) && tries !== 500);

  if (tries === 500) return null;

  const team = room.mode === 'team' ? (Object.keys(room.entities).length % 2) + 1 : 0;
  const color = room.mode === 'team' ? TEAM_COLORS[team] : getRandomColor();

  room.entities[id] = { id, name, isBot, team, color, troops: 100, cells: 1 };
  room.owner[sy][sx] = id;
  return room.entities[id];
}

function fillBots(room) {
  let count = Object.keys(room.entities).length;
  let botIdx = 1;
  while (MAX_ENTITIES > count) {
    const botId = 'bot_' + Date.now() + '_' + (botIdx++);
    if (spawnEntity(room, botId, 'Bot ' + botIdx, true)) {
      count++;
    } else {
      break;
    }
  }
}

fillBots(rooms.ffa);
fillBots(rooms.team);

function expandEntity(room, entityId, targetX, targetY, ratio) {
  const ent = room.entities[entityId];
  if (!ent || 10 > ent.troops) return;

  const spend = Math.floor(ent.troops * ratio);
  if (5 > spend) return;

  let power = spend;
  const dirs = [[0,1],[0,-1],[1,0],[-1,0]];

  for (let y = 0; ROWS > y && power > 0; y++) {
    for (let x = 0; COLS > x && power > 0; x++) {
      if (room.owner[y][x] === entityId) {
        const dist = Math.hypot(x - targetX, y - targetY);
        if (dist > 25 && Math.random() > 0.2) continue;

        for (const [dx, dy] of dirs) {
          const nx = x + dx, ny = y + dy;
          if (nx >= 0 && COLS > nx && ny >= 0 && ROWS > ny && room.terrain[ny][nx] > 0) {
            const targetOwner = room.owner[ny][nx];
            if (targetOwner === entityId) continue;
            if (room.mode === 'team' && targetOwner && room.entities[targetOwner] && room.entities[targetOwner].team === ent.team) continue;

            const cost = targetOwner === 0 ? 3 : 8;
            if (power >= cost) {
              power -= cost;
              if (targetOwner && room.entities[targetOwner]) {
                room.entities[targetOwner].cells--;
              }
              room.owner[ny][nx] = entityId;
              ent.cells++;
            }
          }
        }
      }
    }
  }
  ent.troops -= (spend - power);
}

function airStrike(room, entityId, cx, cy) {
  const ent = room.entities[entityId];
  if (!ent || 150 > ent.troops) return;

  ent.troops = Math.floor(ent.troops * 0.7);

  for (let y = cy - 2; cy + 2 >= y; y++) {
    for (let x = cx - 2; cx + 2 >= x; x++) {
      if (x >= 0 && COLS > x && y >= 0 && ROWS > y && room.terrain[y][x] > 0) {
        const targetOwner = room.owner[y][x];
        if (targetOwner && targetOwner !== entityId) {
          if (room.mode === 'team' && room.entities[targetOwner] && room.entities[targetOwner].team === ent.team) continue;
          if (room.entities[targetOwner]) {
            room.entities[targetOwner].troops = Math.max(0, room.entities[targetOwner].troops - 25);
            room.entities[targetOwner].cells--;
          }
          room.owner[y][x] = 0;
        }
        if (room.terrain[y][x] > 1) room.terrain[y][x]--;
      }
    }
  }
}

setInterval(() => {
  ['ffa', 'team'].forEach(mode => {
    const room = rooms[mode];

    for (let y = 0; ROWS > y; y++) {
      for (let x = 0; COLS > x; x++) {
        const oid = room.owner[y][x];
        if (oid && room.entities[oid]) {
          room.entities[oid].troops += room.terrain[y][x] * 0.5;
        }
      }
    }

    Object.values(room.entities).forEach(ent => {
      if (0 >= ent.cells) {
        delete room.entities[ent.id];
        return;
      }
      ent.troops = Math.floor(ent.troops);

      if (ent.isBot && ent.troops > 80 && 0.25 > Math.random()) {
        expandEntity(room, ent.id, Math.floor(Math.random() * COLS), Math.floor(Math.random() * ROWS), 0.4);
      }
    });

    if (MAX_ENTITIES > Object.keys(room.entities).length) {
      fillBots(room);
    }

    io.to(mode).emit('state', {
      terrain: room.terrain,
      owner: room.owner,
      entities: room.entities
    });
  });
}, 250);

io.on('connection', (socket) => {
  let currentMode = null;

  socket.on('join', ({ name, mode }) => {
    currentMode = mode === 'team' ? 'team' : 'ffa';
    socket.join(currentMode);
    const room = rooms[currentMode];

    const botKey = Object.keys(room.entities).find(k => room.entities[k].isBot);
    if (botKey) {
      for (let y = 0; ROWS > y; y++) {
        for (let x = 0; COLS > x; x++) {
          if (room.owner[y][x] === botKey) room.owner[y][x] = 0;
        }
      }
      delete room.entities[botKey];
    }

    spawnEntity(room, socket.id, name || 'Oyuncu', false);
  });

  socket.on('attack', ({ x, y, ratio }) => {
    if (currentMode) expandEntity(rooms[currentMode], socket.id, x, y, ratio);
  });

  socket.on('airstrike', ({ x, y }) => {
    if (currentMode) airStrike(rooms[currentMode], socket.id, x, y);
  });

  socket.on('disconnect', () => {
    if (currentMode && rooms[currentMode].entities[socket.id]) {
      const room = rooms[currentMode];
      for (let y = 0; ROWS > y; y++) {
        for (let x = 0; COLS > x; x++) {
          if (room.owner[y][x] === socket.id) room.owner[y][x] = 0;
        }
      }
      delete room.entities[socket.id];
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('Sunucu ' + PORT + ' portunda calisiyor'));
