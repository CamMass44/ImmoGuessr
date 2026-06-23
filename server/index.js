'use strict';
require('dotenv').config();
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const rooms = require('./rooms');
const game = require('./game');
const listings = require('./listings');

rooms.init(game); // injection : rooms délègue la logique de manche à game

const app = express();
app.set('trust proxy', 1); // derrière le reverse proxy HTTPS de l'hébergeur (Render, etc.)
const server = http.createServer(app);
const io = new Server(server, { pingInterval: 10000, pingTimeout: 20000 });

app.get('/healthz', (req, res) => res.status(200).send('ok'));
app.get('/api/pool', (req, res) => res.json(listings.info()));
app.get('/api/metros', (req, res) => res.json(listings.metros()));

app.use(express.static(path.join(__dirname, '..', 'client')));

io.on('connection', (socket) => rooms.attach(io, socket));

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  const i = listings.info();
  console.log(`ImmoGuessr — serveur sur le port ${PORT} (${i.count} annonces, source: ${i.source})`);
});
