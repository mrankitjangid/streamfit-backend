const os = require('os');
module.exports = {
    numWorkers: process.env.NUM_WORKERS || Object.keys(os.cpus()).length,
    mediaCodecs: [
        {
            kind: 'audio',
            mimeType: 'audio/opus',
            clockRate: 48000,
            channels: 2
        },
        {
            kind: 'video',
            mimeType: 'video/VP8',
            clockRate: 90000,
            parameters: {
                'x-google-start-bitrate': 1000
            }
        }
    ],
    listenIps: [
        {
            ip: process.env.LISTEN_IP || '0.0.0.0',
            announcedIp: process.env.ANNOUNCED_IP || process.env.RENDER_EXTERNAL_URL?.replace('https://', '').replace('http://', '') || '127.0.0.1',
        }
    ],
};
