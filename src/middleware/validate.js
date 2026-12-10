// Checks the request body / query against a zod schema before the controller runs.
// If the data is wrong, the app gets a 400 with a list of what's wrong.
const { ApiError } = require('../utils/ApiError');

function validate(schema, source = 'body') {
  return (req, _res, next) => {
    const result = schema.safeParse(req[source] ?? {});
    if (!result.success) {
      const details = result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
      throw new ApiError(400, details[0]?.message || 'Invalid data', details);
    }
    // Replace with the cleaned-up data (trimmed strings, defaults applied).
    req.valid = result.data;
    next();
  };
}

module.exports = { validate };
