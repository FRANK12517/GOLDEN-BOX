// Vercel's static function entry point for every /api/* request.
// vercel.json supplies the original route in the `path` query parameter.
const handler = require('./[...path]');

module.exports = (req, res) => {
  const route = req.query && req.query.path;
  if (route !== undefined) req.apiPath = route;
  return handler(req, res);
};
