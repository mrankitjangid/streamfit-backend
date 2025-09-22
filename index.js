require('dotenv').config();
const http = require('http');
const express = require('express');
const mediasoup = require('mediasoup');
const socketIO = require('socket.io');

const config = require('./config');
const Room = require('./Room');
const Member = require('./Member');

const app = express();
const server = http.createServer(app);
const io = socketIO(server, {
    cors: {
        origin: '*',
        methods: '*'
    }
});

const rooms = new Map();
let workers = [];
let nextMSWorkerIdx = 0;

async function createMediasoupWorkers() {
    let { numWorkers } = config;

    for (let i = 0; i < numWorkers; i++) {
        let worker = await mediasoup.createWorker();

        worker.on('died', () => {
            console.log('Worker died pid:', worker.pid);
        });

        workers.push(worker);
    }
}

const PORT = process.env.PORT || process.env.BACKEND_PORT || 3000;

io.on('connection', (socket) => {
    console.log('Client connected:', socket.id);
    socket.emit('connection-success');

    socket.on('hello-server', (_, callback) => {
        console.log('Client says hello');
        callback({ message: 'hello client' });
    });

    socket.on('join-room', async ({ room_id, name }, cb) => {
        if (!room_id || !name) {
            cb({ error: 'room_id and name are required' });
            return;
        }

        try {
            if (!rooms.has(room_id)) {
                console.log('Created room:', room_id);
                let worker = await getMediasoupWorker();
                const room = new Room(room_id, worker, io);
                await room.initialize(); // Initialize the router
                rooms.set(room_id, room);
            }

            rooms.get(room_id).addMember(new Member(socket.id, name));
            socket.room_id = room_id;
            cb({ room_id });
        } catch (error) {
            console.error('Error joining room:', error);
            cb({ error: error.message });
        }
    });

    socket.on('getRouterRtpCapabilities', (_, callback) => {
        try {
            if (!socket.room_id || !rooms.has(socket.room_id)) {
                callback({ error: 'Not in a room' });
                return;
            }

            const rtpCapabilities = rooms.get(socket.room_id).getRtpCapabilities();
            callback(rtpCapabilities);
        } catch (err) {
            console.error('Error getting RTP capabilities:', err);
            callback({ error: err.message });
        }
    });

    socket.on('getProducers', () => {
        if (!socket.room_id || !rooms.has(socket.room_id)) {
            console.warn('Client not in room, cannot get producers');
            return;
        }

        console.log('Get producers:', socket.id);
        const producerList = rooms.get(socket.room_id).getProducers();
        socket.emit('newProducers', producerList);
    });

    socket.on('createWebRtcTransport', async (_, cb) => {
        console.log('Create transport:', socket.id);

        if (!socket.room_id || !rooms.has(socket.room_id)) {
            cb({ error: 'Not in a room' });
            return;
        }

        try {
            const { params } = await rooms.get(socket.room_id).createWebRtcTransport(socket.id);
            cb(params);
        } catch (err) {
            console.error('Error creating WebRTC transport:', err);
            cb({ error: err.message });
        }
    });

    socket.on('connectTransport', async ({ transport_id, dtlsParameters }, cb) => {
        console.log('Connect transport:', socket.id);

        if (!socket.room_id || !rooms.has(socket.room_id)) {
            cb({ error: 'Not in a room' });
            return;
        }

        try {
            await rooms.get(socket.room_id).connectTransport(socket.id, transport_id, dtlsParameters);
            cb('success');
        } catch (error) {
            console.error('Error connecting transport:', error);
            cb({ error: error.message });
        }
    });

    socket.on('produce', async ({ kind, rtpParameters, transport_id }, cb) => {
        console.log('request to produce, room:', socket.room_id);
        if (!socket.room_id || !rooms.has(socket.room_id)) {
            cb({ error: 'Not in a room' });
            return;
        }

        try {
            const producer_id = await rooms.get(socket.room_id)
                .produce(socket.id, transport_id, rtpParameters, kind);
            console.log('producing with producer_id:', producer_id);
            cb({ producer_id });
        } catch (error) {
            console.error('Error producing:', error);
            cb({ error: error.message });
        }
    });

    socket.on('consume', async ({ consumerTransportId, producerId, rtpCapabilities }, cb) => {
        if (!socket.room_id || !rooms.has(socket.room_id)) {
            cb({ error: 'Not in a room' });
            return;
        }

        try {
            const params = await rooms.get(socket.room_id)
                .consume(socket.id, consumerTransportId, producerId, rtpCapabilities);
            cb(params);
        } catch (error) {
            console.error('Error consuming:', error);
            cb({ error: error.message });
        }
    });

    socket.on('producerClosed', ({ producer_id }) => {
        console.log('Producer closed', producer_id);

        if (socket.room_id && rooms.has(socket.room_id)) {
            rooms.get(socket.room_id).closeProducer(socket.id, producer_id);
        }
    });

    socket.on('exit-room', async (_, cb) => {
        if (!socket.room_id) {
            cb({ error: 'room_id is required' });
            return;
        }

        if (!rooms.has(socket.room_id)) {
            cb({ error: 'Room not found' });
            return;
        }

        try {
            rooms.get(socket.room_id).removeMember(socket.id);

            if (rooms.get(socket.room_id).members.length === 0) {
                rooms.delete(socket.room_id); // Fixed typo: was socket.romm_id
                console.log('Room deleted:', socket.room_id);
            }

            socket.room_id = null;
            cb('room exited successfully');
        } catch (error) {
            console.error('Error exiting room:', error);
            cb({ error: error.message });
        }
    });

    socket.on('disconnect', () => {
        console.log('Client disconnected:', socket.id);

        if (socket.room_id && rooms.has(socket.room_id)) {
            rooms.get(socket.room_id).removeMember(socket.id);

            // Clean up empty rooms
            if (rooms.get(socket.room_id).members.length === 0) {
                rooms.delete(socket.room_id);
                console.log('Room deleted after disconnect:', socket.room_id);
            }
        }
    });
});

server.listen(PORT, async () => {
    try {
        await createMediasoupWorkers();
        console.log('Server listening on port:', PORT);
        console.log('MediaSoup workers created:', workers.length);
    } catch (error) {
        console.error('Failed to start server:', error);
        process.exit(1);
    }
});

function getMediasoupWorker() {
    const worker = workers[nextMSWorkerIdx++];
    nextMSWorkerIdx %= workers.length;
    return worker;
}
