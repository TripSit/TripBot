/* eslint-disable @stylistic/max-len */

import express from 'express';
import bodyParser from 'body-parser';
import morgan from 'morgan';

import helmet from 'helmet';
import RateLimit from 'express-rate-limit';

import { notFound, errorHandler } from './middlewares/middlewares';

import api1 from './v1';
import api2 from './v2';
import readinessRouter from './readiness.routes';

const F = f(__filename);

log.info(F, 'Started!');

const app = express();

// Middleware to log before rate limiting
// app.use((req, res, next) => {
//   // console.log(`Incoming request for ${req.method} ${req.url}`);
//   next();
// });

// set up rate limiter: maximum of 120 requests per minute
const limiter = RateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: 120,
  // Guest chat has its own creation/IP and authenticated session limits.
  skip: req => req.path === '/api/v2/webchat' || req.path.startsWith('/api/v2/webchat/'),
  handler: (req, res /* next */) => {
    res.status(429).send('Too many requests, please try again later.');
  },
});

// Apply rate limiter to all requests
app.use(limiter);

// For traefik reverse proxy
app.set('trust proxy', 2);

// Standard middleware
app.use(morgan('tiny'));
app.use(helmet());
app.use(express.json({ limit: '500kb' })); // configure the app to parse requests with JSON payloads & increase input size limit
app.use(express.urlencoded({ extended: false })); // configure the app to parse requests with urlencoded payloads
app.use(bodyParser.text()); // configure the app to be able to read text

// CORS middleware
app.use((req, res, next) => {
  const allowedOrigins = [`https://${process.env.DNS_DOMAIN}`, `https://${process.env.BOT_DOMAIN}`, 'https://tripsit.me', 'https://tripbot.info'];
  const { origin } = req.headers;
  if (origin) {
    if (allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    }
    res.header(
      'Access-Control-Allow-Headers',
      'Origin, X-Requested-With, Content-Type, Accept, Authorization',
    );
    res.header(
      'Access-Control-Allow-Methods',
      'GET, POST, PUT, DELETE, OPTIONS',
    );
  }

  // Handle preflight OPTIONS requests
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }

  return next();
});

// Routes
app.use('/api/health', readinessRouter);
app.get('/api/ip', (request, response) => response.send(request.ip));
app.get('/api', (req, res) => {
  res.json({
    welcome: 'Welcome to TripSit\'s API endpoint.',
    description: 'You likely want one of the below endpoints.',
    developers: 'Want type definitions? npm install tripsit/drugs and import { Drug, Interaction, Category } from \'tripsit_drug_db\';',
    data: 'Want to change the data here? Check out the drug database repo at https://github.com/tripsit/drugs',
    discord: 'Want to discuss this API or other TripSit projects? Join the discord https://discord.gg/tripsit and check out the development rooms.',
    github: 'Want to help improve the API? Check out the code on the github: https://github.com/TripSit/TripBot/tree/main/src/api',
    endpoints: {
      '/tripsit': {
        description: 'TripSit\'s original API, preserved for legacy purposes.',
        endpoints: {
          '/getAllDrugNames': {
            output: 'string[]',
          },
          '/getAllDrugNamesByCategory': {
            output: 'string[]',
          },
          '/getAllDrugs': {
            output: '{ [drugName: string]: Drug }, See github.com/tripsit/drugs for type info',
          },
          '/getAllCategories': {
            output: 'string[]',
          },
          '/getAllDrugAliases': {
            output: 'string[]',
          },
          '/getDrug': {
            input: {
              drugName: 'string',
            },
            example: '/getDrug/DXM',
            output: {
              success: 'Drug Object, see github./com/tripsit/drugs for type info',
              error: {
                err: 'boolean',
                msg: 'string',
                options: 'string[]',
              },
            },
          },
          '/getInteraction': {
            input: {
              drugA: 'string',
              drugB: 'string',
            },
            example: '/getInteraction/DXM/MDMA',
            output: {
              success: {
                result: 'string',
                interactionCategoryA: 'string',
                interactionCategoryB: 'string',
                definition: 'string?',
                thumbnail: 'string?',
                color: 'string?',
                note: 'string?',
                source: 'string?',
              },
              error: {
                err: 'boolean',
                msg: 'string',
                options: 'string[]',
              },
            },
          },
        },
      },
      // '/v1': {
      //   description: 'Same as /tripsit, just renamed to v1 for consistency.',
      // },
      // '/v2': {
      //   description: 'TripSit\'s new API, under active development.',
      //   warning: 'This does not work, don\'t use it',
      //   endpoints: [
      //     '/drugs',
      //     '/interactions',
      //     '/combinations',
      //     '/categories',
      //     '/aliases',
      //     '/search',
      //   ],
      // },
    },
  });
});
app.use('/api/tripsit', api1);
app.use('/api/v1', api1);
app.use('/api/v2', api2);

// Error handling
app.use(notFound);
app.use(errorHandler);

export default app;
