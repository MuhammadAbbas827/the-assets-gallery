const serverless = require('serverless-http');
const app = require('../../backend/server-postgres');

exports.handler = serverless(app, {
  basePath: '/.netlify/functions/api'
});
