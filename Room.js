const { listenIp } = require('../temp/mediasoup-sfu-webrtc-video-rooms/src/config');
const config = require('./config');

module.exports = class Room {
    constructor(room_id, worker, io) {
        this.id = room_id;
        this.io = io;
        this.members = new Map();
        this.intervals = [];
        this.router = null; // Initialize as null
        this._worker = worker; // Assign the worker
    }

    async initialize() {
        try {
            const mediaCodecs = config.mediaCodecs;
            this.router = await this.worker.createRouter({ mediaCodecs });
            console.log('Router created for room:', this.id);
        } catch (error) {
            console.error('Failed to create router for room:', this.id, error);
            throw error;
        }
    }

    addMember(member) {
        this.members.set(member.id, member);
        console.log('Member', member.id, 'joined room:', this.id);
    }

    removeMember(member_socket_id) {
        const member = this.members.get(member_socket_id);
        if (member) {
            member.close();
            this.members.delete(member_socket_id);
            console.log('Member', member_socket_id, 'left room:', this.id);
        }
    }

    getProducers() {
        let producerList = [];
        this.members.forEach(member => {
            member.producers.forEach(producer => {
                producerList.push({
                    producer_id: producer.id
                });
            });
        });
        return producerList;
    }

    getRtpCapabilities() {
        if (!this.router) {
            throw new Error('Router not initialized');
        }
        return this.router.rtpCapabilities;
    }

    async createWebRtcTransport(socket_id) {
        if (!this.router) {
            throw new Error('Router not initialized');
        }

        const transport = await this.router.createWebRtcTransport({
            listenIps: config.listenIps,
            enableUdp: true,
            enableTcp: true,
            preferUdp: true
        });

        transport.on(
            'dtlsstatechange',
            (state) => {
                if (state === 'closed') {
                    console.log('Transport closed', socket_id);
                    transport.close();
                }
            }
        );

        transport.on('close', () => {
            console.log('Transport closing', socket_id);
        });

        const member = this.members.get(socket_id);
        if (member) {
            member.addTransport(transport);
        }

        return {
            params: {
                id: transport.id,
                iceParameters: transport.iceParameters,
                iceCandidates: transport.iceCandidates,
                dtlsParameters: transport.dtlsParameters,
            }
        }
    }

    async connectTransport(socket_id, transport_id, dtlsParameters) {
        if (!this.members.has(socket_id)) {
            throw new Error('Member not found');
        }
        await this.members.get(socket_id).connectTransport(transport_id, dtlsParameters);
    }

    async produce(socket_id, producer_transport_id, rtpParameters, kind) {
        if (!this.members.has(socket_id)) {
            throw new Error('Member not found');
        }

        const producer = await this.members.get(socket_id)
            .createProducer(producer_transport_id, rtpParameters, kind);

        this.broadcast(socket_id, 'newProducers', [{
            producer_id: producer.id,
            producer_socket_id: socket_id
        }]);

        return producer.id;
    }

    async consume(socket_id, consumer_transport_id, producer_id, rtpCapabilities) {
        if (!this.members.has(socket_id)) {
            throw new Error('Member not found');
        }

        if (!this.router) {
            throw new Error('Router not initialized');
        }

        if (!this.router.canConsume({
            producerId: producer_id,
            rtpCapabilities
        })) {
            console.log('Cannot consume - incompatible RTP capabilities');
            throw new Error('Cannot consume - incompatible RTP capabilities');
        }

        const { consumer, params } = await this.members
            .get(socket_id)
            .createConsumer(consumer_transport_id, producer_id, rtpCapabilities);

        if (params.kind === 'video') {
            let previousStats = null;

            try {
                const interval = setInterval(async () => {
                    if (!consumer || consumer.closed) {
                        clearInterval(interval);
                        return;
                    }

                    try {
                        const stats = await consumer.getStats();
                        const inbound = stats.find(stat => stat.type === 'inbound-rtp');
                        const outbound = stats.find(stat => stat.type === 'outbound-rtp');

                        if (!inbound || !previousStats) {
                            previousStats = inbound;
                            return;
                        }

                        const deltaBytes = inbound.byteCount - previousStats?.byteCount;
                        const deltaTimeMs = inbound.timestamp - previousStats?.timestamp;

                        const packetsLost = inbound?.packetsLost ?? 0;
                        const packetsReceived = inbound?.packetCount ?? 0;
                        const totalPackets = packetsReceived + packetsLost;

                        const bandwidth = (inbound?.bitrate ? inbound.bitrate / (1024 * 1024) : 0).toFixed(2);
                        const packet_loss = totalPackets > 0 ? (packetsLost / totalPackets) * 100 : 0;
                        const jitter = inbound?.jitter ?? 0;
                        const latency = outbound?.roundTripTime?.toFixed(2) ?? 0;
                        const throughputBps = deltaTimeMs > 0 ? (deltaBytes * 8 * 1000) / deltaTimeMs : 0;
                        const throughput = (inbound?.bitrate > 0 ? throughputBps / inbound.bitrate : 0).toFixed(2);

                        previousStats = inbound;

                        const data = {
                            bandwidth,
                            throughput,
                            packet_loss,
                            latency,
                            jitter
                        };

                        // Send to model backend for optimization
                        try {
                            const response = await fetch((process.env.MODEL_BACKEND_URL || 'http://0.0.0.0:8000') + '/optimize', {
                                method: 'POST',
                                headers: {
                                    'Content-Type': 'application/json'
                                },
                                body: JSON.stringify(data)
                            });

                            if (response.ok) {
                                const optimizationResponse = await response.json();
                                optimizationResponse.producer_id = producer_id;
                                console.log('Backend response:', optimizationResponse);

                                this.broadcast_to_all('consumer-stats', optimizationResponse);

                                // Apply optimization if available
                                const optimalConfig = optimizationResponse?.optimal_configuration;
                                if (optimalConfig && consumer && !consumer.closed && consumer.type === 'simulcast') {
                                    const spatialLayerMap = {
                                        '4K': 0,
                                        'FHD': 1,
                                        'HD': 2,
                                        'SD': 3
                                    };

                                    const recommendedQuality = optimalConfig.video_quality;
                                    const spatialLayer = spatialLayerMap[recommendedQuality];

                                    if (spatialLayer !== undefined) {
                                        try {
                                            await consumer.setPreferredLayers({ spatialLayer });
                                            console.log(`Successfully set spatial layer to ${spatialLayer}`);
                                        } catch (error) {
                                            console.error('Error setting preferred layer:', error);
                                        }
                                    }
                                }
                            }
                        } catch (error) {
                            console.error('Error communicating with backend:', error);
                        }

                        console.log('consumer stats', data);
                    } catch (err) {
                        console.error('Error getting consumer stats:', err);
                    }
                }, 2000);

                this.intervals.push(interval);

            } catch (err) {
                console.error('Error setting up stats monitoring:', err);
            }
        }

        consumer.on(
            'producerclose',
            function() {
                this.intervals.forEach(interval => clearInterval(interval));
                this.intervals = [];

                console.log('Producer close', producer_id);
                this.members.get(socket_id).removeConsumer(consumer.id);
                this.io.to(socket_id).emit('consumerClosed', {
                    consumer_id: consumer.id
                });
            }.bind(this)
        );

        return params;
    }

    closeProducer(socket_id, producer_id) {
        const member = this.members.get(socket_id);
        if (member) {
            member.closeProducer(producer_id);
        }
    }

    broadcast(socket_id, name, data) {
        for (let sid of Array.from(this.members.keys())) {
            if (socket_id !== sid) {
                this.io.to(sid).emit(name, data);
            }
        }
    }

    broadcast_to_all(name, data) {
        for (let sid of Array.from(this.members.keys())) {
            this.io.to(sid).emit(name, data);
        }
    }

    // Getter for worker (needed for initialization)
    get worker() {
        return this._worker;
    }

    // Setter for worker (needed for initialization)
    set worker(w) {
        this._worker = w;
    }
}
