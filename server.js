const http = require("http");
const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");

const PORT = process.env.PORT || 3000;
const HOST = "0.0.0.0";
const ROOT = __dirname;
const SIZE = 4;
const WIN_LENGTH = 3;

const rooms = new Map();

function sendJson(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function sendFile(res, filePath, contentType) {
  fs.readFile(filePath, (error, data) => {
    if (error) {
      sendJson(res, 404, { error: "Nie znaleziono pliku." });
      return;
    }

    res.writeHead(200, { "Content-Type": contentType });
    res.end(data);
  });
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";

    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) {
        reject(new Error("Za duzo danych."));
      }
    });

    req.on("end", () => {
      if (!body) {
        resolve({});
        return;
      }

      try {
        resolve(JSON.parse(body));
      } catch (error) {
        reject(new Error("Niepoprawny JSON."));
      }
    });

    req.on("error", reject);
  });
}

function generateRoomCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";

  do {
    code = "";
    for (let i = 0; i < 6; i += 1) {
      code += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
  } while (rooms.has(code));

  return code;
}

function emptyBoard() {
  return Array(SIZE * SIZE).fill("");
}

function getWinningLine(board) {
  const directions = [
    [0, 1],
    [1, 0],
    [1, 1],
    [1, -1]
  ];

  for (let row = 0; row < SIZE; row += 1) {
    for (let col = 0; col < SIZE; col += 1) {
      const current = board[row * SIZE + col];
      if (!current) {
        continue;
      }

      for (const [dRow, dCol] of directions) {
        const line = [row * SIZE + col];

        for (let step = 1; step < WIN_LENGTH; step += 1) {
          const nextRow = row + dRow * step;
          const nextCol = col + dCol * step;

          if (
            nextRow < 0 ||
            nextRow >= SIZE ||
            nextCol < 0 ||
            nextCol >= SIZE
          ) {
            break;
          }

          const nextIndex = nextRow * SIZE + nextCol;
          if (board[nextIndex] !== current) {
            break;
          }

          line.push(nextIndex);
        }

        if (line.length === WIN_LENGTH) {
          return line;
        }
      }
    }
  }

  return null;
}

function serializeRoom(room) {
  return {
    board: room.board,
    currentTurn: room.currentTurn,
    winner: room.winner,
    winnerLine: room.winnerLine,
    isDraw: room.isDraw,
    players: room.players.map((player) => ({
      symbol: player.symbol,
      connected: true
    })),
    version: room.version
  };
}

function createRoom() {
  const roomCode = generateRoomCode();
  const playerId = randomUUID();
  const room = {
    roomCode,
    board: emptyBoard(),
    currentTurn: "X",
    winner: "",
    winnerLine: [],
    isDraw: false,
    version: 1,
    players: [
      { id: playerId, symbol: "X" }
    ],
    updatedAt: Date.now()
  };

  rooms.set(roomCode, room);
  return {
    roomCode,
    playerId,
    playerSymbol: "X",
    state: serializeRoom(room)
  };
}

function joinRoom(roomCode) {
  const room = rooms.get(roomCode);
  if (!room) {
    throw new Error("Nie ma pokoju z takim kodem.");
  }

  if (room.players.length >= 2) {
    throw new Error("Ten pokoj ma juz 2 graczy.");
  }

  const playerId = randomUUID();
  room.players.push({ id: playerId, symbol: "O" });
  room.version += 1;
  room.updatedAt = Date.now();

  return {
    roomCode,
    playerId,
    playerSymbol: "O",
    state: serializeRoom(room)
  };
}

function getRoomAndPlayer(roomCode, playerId) {
  const room = rooms.get(roomCode);
  if (!room) {
    throw new Error("Pokoj juz nie istnieje.");
  }

  const player = room.players.find((entry) => entry.id === playerId);
  if (!player) {
    throw new Error("Nie nalezysz do tego pokoju.");
  }

  return { room, player };
}

function applyMove(roomCode, playerId, index) {
  const { room, player } = getRoomAndPlayer(roomCode, playerId);

  if (room.players.length < 2) {
    throw new Error("Poczekaj, az dolaczy drugi gracz.");
  }

  if (room.winner || room.isDraw) {
    throw new Error("Runda juz sie skonczyla.");
  }

  if (room.currentTurn !== player.symbol) {
    throw new Error("To nie Twoj ruch.");
  }

  if (!Number.isInteger(index) || index < 0 || index >= room.board.length) {
    throw new Error("Niepoprawne pole.");
  }

  if (room.board[index]) {
    throw new Error("To pole jest juz zajete.");
  }

  room.board[index] = player.symbol;
  const winnerLine = getWinningLine(room.board);

  if (winnerLine) {
    room.winner = player.symbol;
    room.winnerLine = winnerLine;
  } else if (room.board.every(Boolean)) {
    room.isDraw = true;
    room.winnerLine = [];
  } else {
    room.currentTurn = player.symbol === "X" ? "O" : "X";
  }

  room.version += 1;
  room.updatedAt = Date.now();
  return serializeRoom(room);
}

function restartRoom(roomCode, playerId) {
  const { room } = getRoomAndPlayer(roomCode, playerId);

  room.board = emptyBoard();
  room.currentTurn = "X";
  room.winner = "";
  room.winnerLine = [];
  room.isDraw = false;
  room.version += 1;
  room.updatedAt = Date.now();

  return serializeRoom(room);
}

function cleanupRooms() {
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    if (now - room.updatedAt > 1000 * 60 * 60 * 4) {
      rooms.delete(code);
    }
  }
}

setInterval(cleanupRooms, 1000 * 60 * 10).unref();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  try {
    if (req.method === "GET" && url.pathname === "/") {
      sendFile(res, path.join(ROOT, "index.html"), "text/html; charset=utf-8");
      return;
    }

    if (req.method === "GET" && url.pathname === "/background.jpg") {
      sendFile(res, path.join(ROOT, "background.jpg"), "image/jpeg");
      return;
    }

    if (req.method === "GET" && url.pathname === "/healthz") {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/create") {
      sendJson(res, 200, createRoom());
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/join") {
      const body = await parseBody(req);
      const roomCode = String(body.roomCode || "").trim().toUpperCase();
      sendJson(res, 200, joinRoom(roomCode));
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/move") {
      const body = await parseBody(req);
      const roomCode = String(body.roomCode || "").trim().toUpperCase();
      const playerId = String(body.playerId || "");
      const index = Number(body.index);
      sendJson(res, 200, { state: applyMove(roomCode, playerId, index) });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/restart") {
      const body = await parseBody(req);
      const roomCode = String(body.roomCode || "").trim().toUpperCase();
      const playerId = String(body.playerId || "");
      sendJson(res, 200, { state: restartRoom(roomCode, playerId) });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/state") {
      const roomCode = String(url.searchParams.get("roomCode") || "").trim().toUpperCase();
      const playerId = String(url.searchParams.get("playerId") || "");
      const knownVersion = Number(url.searchParams.get("version") || "-1");
      const { room } = getRoomAndPlayer(roomCode, playerId);
      const state = serializeRoom(room);

      sendJson(res, 200, {
        changed: state.version !== knownVersion,
        state
      });
      return;
    }

    sendJson(res, 404, { error: "Nie znaleziono strony." });
  } catch (error) {
    sendJson(res, 400, { error: error.message || "Wystapil blad." });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Serwer dziala na http://localhost:${PORT}`);
});
