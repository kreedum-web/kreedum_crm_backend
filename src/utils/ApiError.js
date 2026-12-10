// A custom error that carries an HTTP status code.
// Throw it anywhere: `throw new ApiError(404, 'Employee not found')`
// and the error middleware turns it into a clean JSON response.
class ApiError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

module.exports = { ApiError };
