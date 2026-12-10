// Last stop for every error. Turns errors into consistent JSON:
// { "success": false, "message": "...", "details": [...] }
const { ApiError } = require('../utils/ApiError');
const { env } = require('../config/env');

function notFound(req, _res, next) {
  next(new ApiError(404, `Route not found: ${req.method} ${req.originalUrl}`));
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, _req, res, _next) {
  // Duplicate key from MongoDB, e.g. same phone number twice.
  if (err.code === 11000) {
    const field = Object.keys(err.keyValue || {})[0] || 'value';
    return res.status(409).json({ success: false, message: `This ${field} is already registered` });
  }
  // Bad MongoDB id like /employees/abc
  if (err.name === 'CastError') {
    return res.status(400).json({ success: false, message: 'Invalid id' });
  }
  // Malformed JSON body
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ success: false, message: 'Invalid JSON body' });
  }

  const status = err instanceof ApiError ? err.status : 500;
  if (status === 500) console.error(err);

  res.status(status).json({
    success: false,
    message: status === 500 && env.nodeEnv === 'production' ? 'Something went wrong' : err.message,
    ...(err.details ? { details: err.details } : {}),
  });
}

module.exports = { notFound, errorHandler };
