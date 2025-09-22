const { ERROR_TYPES, ERROR_MESSAGES, ERROR_STATUS_CODES, ERROR_SEVERITY } = require('../errors/errorTypes');

// Error logger utility
class ErrorLogger {
    static log(error, context = '', additionalData = {}) {
        const timestamp = new Date().toISOString();
        const logEntry = {
            timestamp,
            error: error.message || error,
            stack: error.stack,
            context,
            ...additionalData
        };

        console.error(`[${timestamp}] ERROR in ${context}:`, {
            message: error.message || error,
            stack: error.stack,
            ...additionalData
        });

        // In production, you might want to send this to a logging service
        // this.sendToLoggingService(logEntry);
    }

    static warn(message, context = '', additionalData = {}) {
        const timestamp = new Date().toISOString();
        console.warn(`[${timestamp}] WARNING in ${context}:`, message, additionalData);
    }

    static info(message, context = '', additionalData = {}) {
        const timestamp = new Date().toISOString();
        console.info(`[${timestamp}] INFO in ${context}:`, message, additionalData);
    }
}

// Main error handler class
class ErrorHandler {
    constructor() {
        this.errorCounts = new Map();
        this.recentErrors = [];
    }

    // Handle and respond to errors
    handleError(error, context = '', socket = null, additionalData = {}) {
        ErrorLogger.log(error, context, additionalData);

        // Track error frequency
        this.trackError(error, context);

        // Determine error type
        const errorType = this.categorizeError(error, context);

        // Create error response
        const errorResponse = this.createErrorResponse(errorType, error, context);

        // Send error to socket if provided
        if (socket) {
            this.sendSocketError(socket, errorResponse, context);
        }

        return errorResponse;
    }

    // Categorize error based on context and error properties
    categorizeError(error, context) {
        // Socket-related errors
        if (context.includes('socket') || context.includes('connection')) {
            if (error.message?.includes('timeout')) {
                return ERROR_TYPES.SOCKET_TIMEOUT;
            }
            return ERROR_TYPES.SOCKET_CONNECTION_ERROR;
        }

        // Room-related errors
        if (context.includes('room')) {
            if (error.message?.includes('not found')) {
                return ERROR_TYPES.ROOM_NOT_FOUND;
            }
            if (error.message?.includes('full')) {
                return ERROR_TYPES.ROOM_FULL;
            }
            return ERROR_TYPES.ROOM_CREATION_FAILED;
        }

        // Transport-related errors
        if (context.includes('transport')) {
            if (error.message?.includes('not found')) {
                return ERROR_TYPES.TRANSPORT_NOT_FOUND;
            }
            return ERROR_TYPES.TRANSPORT_CREATION_FAILED;
        }

        // Producer/Consumer errors
        if (context.includes('producer')) {
            if (error.message?.includes('not found')) {
                return ERROR_TYPES.PRODUCER_NOT_FOUND;
            }
            return ERROR_TYPES.PRODUCER_CREATION_FAILED;
        }

        if (context.includes('consumer')) {
            if (error.message?.includes('not found')) {
                return ERROR_TYPES.CONSUMER_NOT_FOUND;
            }
            return ERROR_TYPES.CONSUMER_CREATION_FAILED;
        }

        // MediaSoup errors
        if (error.message?.includes('mediasoup') || error.message?.includes('rtp')) {
            return ERROR_TYPES.MEDIASOUP_DEVICE_ERROR;
        }

        // Network errors
        if (error.code === 'ECONNREFUSED' || error.code === 'ENOTFOUND') {
            return ERROR_TYPES.NETWORK_ERROR;
        }

        // Default to generic error
        return ERROR_TYPES.NETWORK_ERROR;
    }

    // Create standardized error response
    createErrorResponse(errorType, originalError, context) {
        const message = ERROR_MESSAGES[errorType] || originalError.message || 'An unexpected error occurred';
        const statusCode = ERROR_STATUS_CODES[errorType] || 500;

        return {
            success: false,
            error: {
                type: errorType,
                message,
                context,
                timestamp: new Date().toISOString(),
                originalError: process.env.NODE_ENV === 'development' ? originalError.message : undefined
            }
        };
    }

    // Send error to socket client
    sendSocketError(socket, errorResponse, context) {
        try {
            socket.emit('error', errorResponse);
        } catch (socketError) {
            ErrorLogger.log(socketError, 'Failed to send socket error', { context });
        }
    }

    // Track error frequency for monitoring
    trackError(error, context) {
        const errorKey = `${context}:${error.message || error}`;
        const currentCount = this.errorCounts.get(errorKey) || 0;
        this.errorCounts.set(errorKey, currentCount + 1);

        // Store recent errors (keep last 100)
        this.recentErrors.push({
            error: error.message || error,
            context,
            timestamp: new Date().toISOString(),
            count: currentCount + 1
        });

        if (this.recentErrors.length > 100) {
            this.recentErrors.shift();
        }

        // Log if error frequency is high
        if (currentCount > 10) {
            ErrorLogger.warn(`High error frequency detected: ${errorKey} (${currentCount + 1} occurrences)`, 'ErrorTracking');
        }
    }

    // Get error statistics
    getErrorStats() {
        return {
            totalErrors: this.recentErrors.length,
            errorCounts: Object.fromEntries(this.errorCounts),
            recentErrors: this.recentErrors.slice(-10), // Last 10 errors
            topErrors: this.getTopErrors(5)
        };
    }

    // Get most frequent errors
    getTopErrors(limit = 10) {
        const errorMap = new Map();

        this.recentErrors.forEach(entry => {
            const key = `${entry.context}:${entry.error}`;
            errorMap.set(key, (errorMap.get(key) || 0) + 1);
        });

        return Array.from(errorMap.entries())
            .sort((a, b) => b[1] - a[1])
            .slice(0, limit)
            .map(([error, count]) => ({ error, count }));
    }

    // Reset error tracking
    resetErrorTracking() {
        this.errorCounts.clear();
        this.recentErrors = [];
        ErrorLogger.info('Error tracking reset', 'ErrorHandler');
    }
}

// Validation utilities
class ValidationUtils {
    static validateRoomId(roomId) {
        if (!roomId || typeof roomId !== 'string') {
            throw new Error('Room ID is required and must be a string');
        }

        if (roomId.length < 3 || roomId.length > 50) {
            throw new Error('Room ID must be between 3 and 50 characters');
        }

        if (!/^[a-zA-Z0-9_-]+$/.test(roomId)) {
            throw new Error('Room ID can only contain letters, numbers, hyphens, and underscores');
        }

        return true;
    }

    static validateUserName(name) {
        if (!name || typeof name !== 'string') {
            throw new Error('Name is required and must be a string');
        }

        if (name.length < 2 || name.length > 50) {
            throw new Error('Name must be between 2 and 50 characters');
        }

        if (!/^[a-zA-Z0-9_\s-]+$/.test(name)) {
            throw new Error('Name can only contain letters, numbers, spaces, hyphens, and underscores');
        }

        return true;
    }

    static validateSocketData(data, requiredFields = []) {
        if (!data || typeof data !== 'object') {
            throw new Error('Invalid data format');
        }

        for (const field of requiredFields) {
            if (!(field in data)) {
                throw new Error(`Missing required field: ${field}`);
            }
        }

        return true;
    }

    static sanitizeInput(input) {
        if (typeof input === 'string') {
            // Remove potentially dangerous characters
            return input.replace(/[<>"/]/g, '').trim();
        }

        if (typeof input === 'object' && input !== null) {
            const sanitized = {};
            for (const [key, value] of Object.entries(input)) {
                sanitized[key] = this.sanitizeInput(value);
            }
            return sanitized;
        }

        return input;
    }
}

// Retry mechanism for operations
class RetryUtils {
    static async withRetry(operation, maxRetries = 3, delay = 1000, context = '') {
        let lastError;

        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
                return await operation();
            } catch (error) {
                lastError = error;

                if (attempt === maxRetries) {
                    ErrorLogger.log(error, `${context} (attempt ${attempt}/${maxRetries})`);
                    throw error;
                }

                // Exponential backoff
                const waitTime = delay * Math.pow(2, attempt - 1);
                ErrorLogger.warn(`Retry attempt ${attempt}/${maxRetries} for ${context} in ${waitTime}ms`, 'RetryUtils');
                await this.sleep(waitTime);
            }
        }

        throw lastError;
    }

    static sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
}

// Create singleton instance
const errorHandler = new ErrorHandler();

module.exports = {
    ErrorHandler,
    ErrorLogger,
    ValidationUtils,
    RetryUtils,
    errorHandler
};
