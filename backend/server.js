const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
  },
});

const PORT = process.env.PORT || 3000;
const rooms = {};

function randomRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  while (code.length < 6) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function createInitialState() {
  const state = {
    turn: 'p1',
    timer: 5.0,
    active: true,
    event: { type: 'none', time: 0 },
    p1: { hp: 100, maxHp: 100, mana: 30, shield: 0, freeze: 0, burn: 0, sHeal: 0, cds: {} },
    bot: { hp: 100, maxHp: 100, mana: 30, shield: 0, freeze: 0, burn: 0, sHeal: 0, cds: {} },
  };
  return state;
}

function calcDamage(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function broadcastRoomState(room, actionLog) {
  if (!room || !room.code) return;
  io.to(room.code).emit('multiplayer:updateState', {
    state: room.state,
    actionLog,
  });
}

function applySkill(room, sid, pid) {
  const state = room.state;
  const opp = pid === 'p1' ? 'bot' : 'p1';
  if (!state.active || state.turn !== pid) return;
  const now = Date.now();
  if (!state[pid].cds) state[pid].cds = {};

  const cooldowns = {
    strike: 5000,
    heal: 13000,
    burning: 20000,
    vampire: 15000,
    shield: 10000,
    freeze: 30000,
    ulti: 30000,
    super_punch: 15000,
    super_heal: 90000,
  };

  if (state[pid].mana < (sid === 'strike' ? 5 : sid === 'heal' ? 50 : sid === 'burning' ? 45 : sid === 'vampire' ? 45 : sid === 'shield' ? 20 : sid === 'freeze' ? 15 : sid === 'ulti' ? 65 : sid === 'super_punch' ? 30 : sid === 'super_heal' ? 10 : 0)) {
    return;
  }
  if (state[pid].cds[sid] && now < state[pid].cds[sid]) {
    return;
  }

  const costMap = {
    strike: 5,
    heal: 50,
    burning: 45,
    vampire: 45,
    shield: 20,
    freeze: 15,
    ulti: 65,
    super_punch: 30,
    super_heal: 10,
  };
  state[pid].mana = Math.max(0, state[pid].mana - costMap[sid]);
  state[pid].cds[sid] = now + cooldowns[sid];

  let logText = '';
  switch (sid) {
    case 'strike': {
      const d = calcDamage(10, 16);
      state[opp].hp = Math.max(0, state[opp].hp - d);
      state[pid].mana = Math.min(100, state[pid].mana + 25);
      logText = `${pid.toUpperCase()} Strike! ${opp.toUpperCase()} -${d} HP.`;
      break;
    }
    case 'heal': {
      const healAmount = 35;
      state[pid].hp = Math.min(state[pid].maxHp, state[pid].hp + healAmount);
      logText = `${pid.toUpperCase()} HEAL +${healAmount} HP.`;
      break;
    }
    case 'burning': {
      state[opp].burn = Math.min(6, state[opp].burn + 4);
      logText = `${pid.toUpperCase()} casts BURNING on ${opp.toUpperCase()}.`;
      break;
    }
    case 'vampire': {
      const damage = calcDamage(15, 20);
      state[opp].hp = Math.max(0, state[opp].hp - damage);
      state[pid].hp = Math.min(state[pid].maxHp, state[pid].hp + 10);
      logText = `${pid.toUpperCase()} drains ${damage} HP with VAMPIRE.`;
      break;
    }
    case 'shield': {
      state[pid].shield = 2;
      state[pid].shieldTurns = 2;
      logText = `${pid.toUpperCase()} raises a SHIELD.`;
      break;
    }
    case 'freeze': {
      state[opp].freeze = Math.max(state[opp].freeze, 3);
      logText = `${pid.toUpperCase()} freezes ${opp.toUpperCase()}.`;
      break;
    }
    case 'ulti': {
      const damage = calcDamage(28, 36);
      state[opp].hp = Math.max(0, state[opp].hp - damage);
      logText = `${pid.toUpperCase()} unleashes ULTI for ${damage} damage.`;
      break;
    }
    case 'super_punch': {
      const total = calcDamage(40, 55);
      state[opp].hp = Math.max(0, state[opp].hp - total);
      state[pid].hp = Math.min(state[pid].maxHp, state[pid].hp + 15);
      logText = `${pid.toUpperCase()} lands SUPER PUNCH for ${total}!`;
      break;
    }
    case 'super_heal': {
      state[pid].sHeal = 5;
      logText = `${pid.toUpperCase()} activates SUPER HEAL.`;
      break;
    }
    default:
      logText = `${pid.toUpperCase()} attempted an unknown skill.`;
  }

  if (state[opp].shield > 0) {
    state[opp].shield -= 1;
    if (state[opp].shield <= 0) state[opp].shield = 0;
  }

  if (state[opp].hp <= 0) {
    state.active = false;
    state.turn = pid;
    broadcastRoomState(room, `${logText} ${pid.toUpperCase()} wins!`);
    return;
  }

  state.turn = opp;
  state.timer = 5.0;
  broadcastRoomState(room, logText);
}

io.on('connection', (socket) => {
  socket.on('multiplayer:createRoom', () => {
    let code = randomRoomCode();
    while (rooms[code]) {
      code = randomRoomCode();
    }
    const room = {
      code,
      players: { p1: socket.id },
      state: createInitialState(),
    };
    rooms[code] = room;
    socket.join(code);
    socket.data.roomCode = code;
    socket.data.playerId = 'p1';
    socket.emit('multiplayer:created', { roomCode: code });
    socket.emit('multiplayer:waiting', { roomCode: code });
  });

  socket.on('multiplayer:joinRoom', ({ roomCode }) => {
    if (!roomCode) {
      socket.emit('multiplayer:error', { message: 'Invalid room code.' });
      return;
    }
    const room = rooms[roomCode];
    if (!room) {
      socket.emit('multiplayer:error', { message: 'Room not found.' });
      return;
    }
    if (Object.keys(room.players).length >= 2) {
      socket.emit('multiplayer:error', { message: 'Room sudah penuh.' });
      return;
    }
    room.players.bot = socket.id;
    socket.join(roomCode);
    socket.data.roomCode = roomCode;
    socket.data.playerId = 'bot';

    const player1Socket = io.sockets.sockets.get(room.players.p1);
    const player2Socket = io.sockets.sockets.get(room.players.bot);

    if (player1Socket) {
      player1Socket.emit('multiplayer:joined', { roomCode });
      player1Socket.emit('multiplayer:start', { roomCode, playerId: 'p1' });
    }
    if (player2Socket) {
      player2Socket.emit('multiplayer:joined', { roomCode });
      player2Socket.emit('multiplayer:start', { roomCode, playerId: 'bot' });
    }
  });

  socket.on('multiplayer:useSkill', ({ roomCode, sid, pid }) => {
    const room = rooms[roomCode];
    if (!room) return;
    if (!socket.data || socket.data.playerId !== pid) return;
    if (!room.state || !room.state.active) return;
    if (room.state.turn !== pid) return;
    applySkill(room, sid, pid);
  });

  socket.on('multiplayer:passTurn', ({ roomCode, pid }) => {
    const room = rooms[roomCode];
    if (!room) return;
    if (!socket.data || socket.data.playerId !== pid) return;
    if (!room.state || !room.state.active) return;
    if (room.state.turn !== pid) return;
    const opp = pid === 'p1' ? 'bot' : 'p1';
    room.state.turn = opp;
    room.state.timer = 5.0;
    broadcastRoomState(room, `${pid.toUpperCase()} passed the turn.`);
  });

  socket.on('disconnect', () => {
    const { roomCode } = socket.data;
    if (!roomCode) return;
    const room = rooms[roomCode];
    if (!room) return;
    const opponent = room.players.p1 === socket.id ? room.players.bot : room.players.p1;
    if (opponent) {
      io.to(opponent).emit('multiplayer:opponentLeft');
    }
    delete rooms[roomCode];
  });
});

app.use(express.static(path.join(__dirname, '..')));

server.listen(PORT, () => {
  console.log(`Server berjalan di http://localhost:${PORT}`);
});
