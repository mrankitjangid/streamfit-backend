module.exports = class Member {
    constructor(socket_id, name) {
        this.id = socket_id;
        this.name = name;

        this.transports = new Map();
        this.consumers = new Map();
        this.producers = new Map();
    }

    addTransport( transport ) {
        this.transports.set(transport.id, transport);
    }

    async connectTransport(transport_id, dtlsParameters) {
        if( !this.transports.has(transport_id) ) return;
        console.log('Connect transport', transport_id);

        await this.transports.get(transport_id).connect({ dtlsParameters });
    }

    async createConsumer(consumer_transport_id, producer_id, rtpCapabilities) {
        const consumerTransport = this.transports.get(consumer_transport_id);
        let consumer = null;
        try {
            consumer = await consumerTransport.consume({
                producerId: producer_id,
                rtpCapabilities,
                paused: false
            });
        } catch( err ) {
            console.error('Consume failed', err);
            return;
        }

        this.consumers.set(consumer.id, consumer);

        consumer.on(
            'transportclose',
            function() {
                console.log('Consumer transport close', consumer_transport_id);
                this.consumers.delete(consumer.id);
            }.bind(this)
        );

        return {
            consumer,
            params: {
                producerId: producer_id,
                id: consumer.id,
                kind: consumer.kind,
                rtpParameters: consumer.rtpParameters,
                type: consumer.type,
                producerPaused: consumer.producerPaused
            }
        }
    }

    async createProducer(producer_transport_id, rtpParameters, kind, type) {
        const producer = await this.transports.get(producer_transport_id).produce({
            kind,
            type,
            rtpParameters
        });

        this.producers.set(producer.id, producer);

        producer.on(
            'transportclose',
            () => {
                console.log('Producer transport closed:', producer.id);
                producer.close();
                this.producers.delete(producer.id);
            }
        );

        return producer;
    }

    closeProducer(producer_id) {
        try {
            this.producers.get(producer_id).close();
        } catch( err ) {
            console.warn(err);
        }
        this.producers.delete(producer_id);
    }

    removeConsumer(consumer_id) {
        this.consumers.delete(consumer_id);
    }

    close() {
        this.transports.forEach((transport) => transport.close());
        this.transports.clear();
    }
}