const { ErrorLogger, ValidationUtils } = require('../utils/errorHandler');
const { ERROR_TYPES } = require('../errors/errorTypes');

// Global error handling middleware
const errorHandler = (err, req, res, next) => {
    ErrorLogger.log(err, 'Global error handler', {
        method: req.method,
        url: req.url,
        ip: req.ip,
        userAgent: req.get('User-Agent')
    });

    // Default error response
    const errorResponse = {
        success: false,
        error: {
            message: 'Internal server error',
            timestamp: new Date().toISOString()
        }
    };

    // Handle specific error types
    if (err.type) {
        errorResponse.error.type = err.type;
        errorResponse.error.message = err.message || 'An error occurred';
    }

    // Set appropriate status code
    const statusCode = err.statusCode || err.status || 500;
    errorResponse.error.statusCode = statusCode;

    // Include stack trace in development
    if (process.env.NODE_ENV === 'development') {
        errorResponse.error.stack = err.stack;
    }

    res.status(statusCode).json(errorResponse);
};

// Socket error handling middleware
const socketErrorHandler = (socket) => {
    // Handle socket errors
    socket.on('error', (error) => {
        ErrorLogger.log(error, 'Socket error', {
            socketId: socket.id,
            roomId: socket.room_id
        });
    });

    // Handle uncaught exceptions in socket handlers
    socket.on('uncaughtException', (error) => {
        ErrorLogger.log(error, 'Socket uncaught exception', {
            socketId: socket.id,
            roomId: socket.room_id
        });

        // Send error to client
        socket.emit('error', {
            success: false,
            error: {
                type: ERROR_TYPES.SOCKET_CONNECTION_ERROR,
                message: 'An unexpected error occurred',
                context: 'socket-handler',
                timestamp: new Date().toISOString()
            }
        });
    });

    // Handle socket timeouts
    socket.on('timeout', () => {
        ErrorLogger.warn('Socket timeout', 'SocketMiddleware', {
            socketId: socket.id,
            roomId: socket.room_id
        });
    });

    return socket;
};

// Request validation middleware
const validateRequest = (requiredFields = []) => {
    return (req, res, next) => {
        try {
            // Check if request body exists
            if (!req.body && requiredFields.length > 0) {
                return res.status(400).json({
                    success: false,
                    error: {
                        type: ERROR_TYPES.INVALID_DATA_FORMAT,
                        message: 'Request body is required',
                        timestamp: new Date().toISOString()
                    }
                });
            }

            // Validate required fields
            for (const field of requiredFields) {
                if (!(field in req.body)) {
                    return res.status(400).json({
                        success: false,
                        error: {
                            type: ERROR_TYPES.MISSING_REQUIRED_FIELD,
                            message: `Missing required field: ${field}`,
                            field,
                            timestamp: new Date().toISOString()
                        }
                    });
                }
            }

            // Sanitize input data
            if (req.body && typeof req.body === 'object') {
                req.body = ValidationUtils.sanitizeInput(req.body);
            }

            next();
        } catch (error) {
            next(error);
        }
    };
};

// Rate limiting middleware (simple in-memory implementation)
const rateLimit = (windowMs = 15 * 60 * 1000, maxRequests = 100) => {
    const requests = new Map();

    return (req, res, next) => {
        const key = req.ip;
        const now = Date.now();
        const windowStart = now - windowMs;

        // Get or create request history for this IP
        if (!requests.has(key)) {
            requests.set(key, []);
        }

        const userRequests = requests.get(key);

        // Remove old requests outside the window
        while (userRequests.length > 0 && userRequests[0] < windowStart) {
            userRequests.shift();
        }

        // Check if limit exceeded
        if (userRequests.length >= maxRequests) {
            ErrorLogger.warn('Rate limit exceeded', 'RateLimitMiddleware', {
                ip: key,
                requestCount: userRequests.length
            });

            return res.status(429).json({
                success: false,
                error: {
                    type: ERROR_TYPES.NETWORK_ERROR,
                    message: 'Too many requests, please try again later',
                    retryAfter: Math.ceil(windowMs / 1000),
                    timestamp: new Date().toISOString()
                }
            });
        }

        // Add current request
        userRequests.push(now);
        requests.set(key, userRequests);

        // Add rate limit headers
        res.set({
            'X-RateLimit-Limit': maxRequests,
            'X-RateLimit-Remaining': Math.max(0, maxRequests - userRequests.length),
            'X-RateLimit-Reset': new Date(now + windowMs).toISOString()
        });

        next();
    };
};

// CORS middleware with error handling
const corsHandler = (req, res, next) => {
    const origin = req.get('Origin');

    // Set CORS headers
    res.header('Access-Control-Allow-Origin', origin || '*');
    res.header('Access-Control-Allow-Methods', 'GET,PUT,POST,DELETE,OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, Content-Length, X-Requested-With');
    res.header('Access-Control-Allow-Credentials', 'true');

    // Handle preflight requests
    if (req.method === 'OPTIONS') {
        res.sendStatus(200);
        return;
    }

    next();
};

// Request logging middleware
const requestLogger = (req, res, next) => {
    const start = Date.now();
    const timestamp = new Date().toISOString();

    // Log request
    ErrorLogger.info(`${req.method} ${req.url}`, 'RequestLogger', {
        ip: req.ip,
        userAgent: req.get('User-Agent'),
        timestamp
    });

    // Log response when finished
    res.on('finish', () => {
        const duration = Date.now() - start;
        const level = res.statusCode >= 400 ? 'warn' : 'info';

        ErrorLogger[level](`Response: ${res.statusCode} ${req.method} ${req.url}`, 'RequestLogger', {
            statusCode: res.statusCode,
            duration: `${duration}ms`,
            timestamp: new Date().toISOString()
        });
    });

    next();
};

// Health check middleware
const healthCheck = (req, res) => {
    res.json({
        success: true,
        status: 'healthy',
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        memory: process.memoryUsage(),
        version: process.version
    });
};

// Graceful shutdown handler
const gracefulShutdown = (server, signal = 'SIGTERM') => {
    ErrorLogger.info(`Received ${signal}, starting graceful shutdown`, 'GracefulShutdown');

    server.close((err) => {
        if (err) {
            ErrorLogger.log(err, 'Error during server shutdown', { signal });
            process.exit(1);
        }

        ErrorLogger.info('Server closed successfully', 'GracefulShutdown');
        process.exit(0);
    });

    // Force shutdown after 10 seconds
    setTimeout(() => {
        ErrorLogger.warn('Forced shutdown after timeout', 'GracefulShutdown');
        process.exit(1);
    }, 10000);
};

module.exports = {
    errorHandler,
    socketErrorHandler,
    validateRequest,
    rateLimit,
    corsHandler,
    requestLogger,
    healthCheck,
    gracefulShutdown
};
