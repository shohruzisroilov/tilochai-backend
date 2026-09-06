export const swaggerDocument = {
  openapi: '3.0.3',
  info: {
    title: 'Suhbatdosh Backend API Documentation',
    version: '1.0.0',
    description: 'API documentation for Suhbatdosh Telegram Mini App & Admin Dashboard',
    contact: {
      name: 'Suhbatdosh Support',
    },
  },
  servers: [
    {
      url: 'https://suhbatdosh.shohruzisroilov.uz',
      description: 'Production API Server',
    },
    {
      url: 'http://localhost:3001',
      description: 'Local Development Server',
    },
  ],
  components: {
    securitySchemes: {
      BearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Enter JWT token generated from /auth/telegram or /auth/mock',
      },
      AdminSecret: {
        type: 'apiKey',
        in: 'header',
        name: 'x-admin-secret',
        description: 'Admin Secret key configured in backend environment',
      },
    },
  },
  paths: {
    '/health': {
      get: {
        summary: 'Health Check',
        tags: ['Health'],
        responses: {
          '200': {
            description: 'Server is running',
          },
        },
      },
    },
    '/auth/telegram': {
      post: {
        summary: 'Authenticate via Telegram WebApp initData',
        tags: ['Auth'],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  initData: { type: 'string' },
                  referrerCode: { type: 'string' },
                },
                required: ['initData'],
              },
            },
          },
        },
        responses: {
          '200': { description: 'Authentication successful' },
          '400': { description: 'Invalid telegram initData' },
        },
      },
    },
    '/auth/mock': {
      post: {
        summary: 'Mock Auth for Development',
        tags: ['Auth'],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  telegram_id: { type: 'number' },
                  display_name: { type: 'string' },
                  username: { type: 'string' },
                },
                required: ['telegram_id'],
              },
            },
          },
        },
        responses: {
          '200': { description: 'Mock authentication successful' },
        },
      },
    },
    '/me': {
      get: {
        summary: 'Get Current User Profile',
        tags: ['User'],
        security: [{ BearerAuth: [] }],
        responses: {
          '200': { description: 'User profile retrieved successfully' },
          '401': { description: 'Unauthorized' },
        },
      },
      put: {
        summary: 'Update Current User Profile',
        tags: ['User'],
        security: [{ BearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  displayName: { type: 'string' },
                  nativeLang: { type: 'string' },
                  learningLang: { type: 'string' },
                  level: { type: 'string', enum: ['beginner', 'intermediate', 'advanced'] },
                  reminderEnabled: { type: 'boolean' },
                  soundEnabled: { type: 'boolean' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Profile updated' },
        },
      },
    },
    '/stats/activity': {
      get: {
        summary: 'Get User Activity History',
        tags: ['User'],
        security: [{ BearerAuth: [] }],
        responses: {
          '200': { description: 'Activity stats retrieved' },
        },
      },
    },
    '/invite': {
      get: {
        summary: 'Get User Referral Link & Stats',
        tags: ['User'],
        security: [{ BearerAuth: [] }],
        responses: {
          '200': { description: 'Referral info retrieved' },
        },
      },
    },
    '/session/{id}': {
      get: {
        summary: 'Get Session Details & Messages',
        tags: ['Sessions'],
        security: [{ BearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: {
          '200': { description: 'Session details' },
          '404': { description: 'Session not found' },
        },
      },
    },
    '/session/{id}/end': {
      post: {
        summary: 'End Active Practice Session',
        tags: ['Sessions'],
        security: [{ BearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: {
          '200': { description: 'Session ended' },
        },
      },
    },
    '/session/{id}/rate': {
      post: {
        summary: 'Rate Partner in Session',
        tags: ['Sessions'],
        security: [{ BearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  rating: { type: 'number', minimum: 1, maximum: 5 },
                },
                required: ['rating'],
              },
            },
          },
        },
        responses: {
          '200': { description: 'Rating submitted' },
        },
      },
    },
    '/session/{id}/report': {
      post: {
        summary: 'Report Partner in Session',
        tags: ['Sessions'],
        security: [{ BearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  reason: { type: 'string' },
                },
                required: ['reason'],
              },
            },
          },
        },
        responses: {
          '200': { description: 'Report submitted' },
        },
      },
    },
    '/ielts/status': {
      get: {
        summary: 'Get User IELTS Test Quota & Status',
        tags: ['IELTS'],
        security: [{ BearerAuth: [] }],
        responses: {
          '200': { description: 'IELTS status details' },
        },
      },
    },
    '/ielts/tests': {
      get: {
        summary: 'List User IELTS Test History',
        tags: ['IELTS'],
        security: [{ BearerAuth: [] }],
        responses: {
          '200': { description: 'List of past tests' },
        },
      },
    },
    '/ielts/tests/start': {
      post: {
        summary: 'Start New IELTS Speaking Test',
        tags: ['IELTS'],
        security: [{ BearerAuth: [] }],
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  mode: { type: 'string', enum: ['quick', 'full'], default: 'full' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Test initialized with questions' },
        },
      },
    },
    '/ielts/tests/{id}/answer': {
      post: {
        summary: 'Upload Audio Answer for Question',
        tags: ['IELTS'],
        security: [{ BearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        ],
        requestBody: {
          required: true,
          content: {
            'audio/ogg': { schema: { type: 'string', format: 'binary' } },
            'audio/webm': { schema: { type: 'string', format: 'binary' } },
            'audio/mp3': { schema: { type: 'string', format: 'binary' } },
          },
        },
        responses: {
          '200': { description: 'Audio answer uploaded successfully' },
        },
      },
    },
    '/ielts/tests/{id}/finish': {
      post: {
        summary: 'Finish Test & Trigger AI Marking',
        tags: ['IELTS'],
        security: [{ BearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: {
          '200': { description: 'AI Evaluation result with band scores' },
        },
      },
    },
    '/payments/plans': {
      get: {
        summary: 'Get Premium Subscription Plans',
        tags: ['Payments'],
        responses: {
          '200': { description: 'List of plans' },
        },
      },
    },
    '/payments/stars/invoice': {
      post: {
        summary: 'Generate Telegram Stars Invoice Link',
        tags: ['Payments'],
        security: [{ BearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  planId: { type: 'string' },
                },
                required: ['planId'],
              },
            },
          },
        },
        responses: {
          '200': { description: 'Invoice link generated' },
        },
      },
    },
    '/reviews': {
      get: {
        summary: 'Get Approved App Reviews',
        tags: ['Reviews'],
        responses: {
          '200': { description: 'Approved reviews' },
        },
      },
      post: {
        summary: 'Submit App Review',
        tags: ['Reviews'],
        security: [{ BearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  rating: { type: 'number', minimum: 1, maximum: 5 },
                  comment: { type: 'string' },
                },
                required: ['rating', 'comment'],
              },
            },
          },
        },
        responses: {
          '200': { description: 'Review submitted' },
        },
      },
    },
    '/leaderboard': {
      get: {
        summary: 'Get Leaderboard Rankings',
        tags: ['Leaderboard'],
        responses: {
          '200': { description: 'Top users list' },
        },
      },
    },
    '/admin/stats': {
      get: {
        summary: 'Get Global Platform Statistics',
        tags: ['Admin'],
        security: [{ AdminSecret: [] }],
        responses: {
          '200': { description: 'System stats' },
          '401': { description: 'Unauthorized' },
        },
      },
    },
    '/admin/users': {
      get: {
        summary: 'List Registered Users with Pagination',
        tags: ['Admin'],
        security: [{ AdminSecret: [] }],
        parameters: [
          { name: 'q', in: 'query', schema: { type: 'string' } },
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 10 } },
        ],
        responses: {
          '200': { description: 'Users list' },
        },
      },
    },
    '/admin/users/ban': {
      post: {
        summary: 'Ban User',
        tags: ['Admin'],
        security: [{ AdminSecret: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { telegram_id: { type: 'number' } },
                required: ['telegram_id'],
              },
            },
          },
        },
        responses: {
          '200': { description: 'User banned' },
        },
      },
    },
    '/admin/settings': {
      get: {
        summary: 'Get App Settings & AI Status',
        tags: ['Admin'],
        security: [{ AdminSecret: [] }],
        responses: {
          '200': { description: 'Settings retrieved' },
        },
      },
      put: {
        summary: 'Update App Settings',
        tags: ['Admin'],
        security: [{ AdminSecret: [] }],
        responses: {
          '200': { description: 'Settings updated' },
        },
      },
    },
    '/admin/broadcast': {
      post: {
        summary: 'Send Global Broadcast Message via Telegram Bot',
        tags: ['Admin'],
        security: [{ AdminSecret: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  message: { type: 'string' },
                  parseMode: { type: 'string', enum: ['HTML', 'Markdown'], default: 'HTML' },
                },
                required: ['message'],
              },
            },
          },
        },
        responses: {
          '200': { description: 'Broadcast sent' },
        },
      },
    },
  },
};

/**
 * Pinned to an exact version rather than the `@5` range.
 *
 * A floating major tag re-resolves on every page load, so the assets this page runs
 * could change under it at any time — and helmet disables CSP for the API, so nothing
 * else constrains what a swapped bundle may do. An exact version on unpkg is immutable.
 */
const SWAGGER_UI_VERSION = '5.17.14';
const SWAGGER_CDN = `https://unpkg.com/swagger-ui-dist@${SWAGGER_UI_VERSION}`;

export function getSwaggerHtml(specUrl = '/docs/swagger.json') {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="robots" content="noindex, nofollow">
  <title>Suhbatdosh Backend API Documentation</title>
  <link rel="stylesheet" href="${SWAGGER_CDN}/swagger-ui.css" />
  <link rel="icon" type="image/png" href="${SWAGGER_CDN}/favicon-32x32.png" />
  <style>
    html { box-sizing: border-box; overflow-y: scroll; }
    *, *:before, *:after { box-sizing: inherit; }
    body { margin: 0; background: #fafafa; }
    .swagger-ui .topbar { display: none; }
  </style>
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="${SWAGGER_CDN}/swagger-ui-bundle.js" charset="UTF-8"></script>
  <script src="${SWAGGER_CDN}/swagger-ui-standalone-preset.js" charset="UTF-8"></script>
  <script>
    window.onload = function() {
      window.ui = SwaggerUIBundle({
        url: "${specUrl}",
        dom_id: '#swagger-ui',
        deepLinking: true,
        presets: [
          SwaggerUIBundle.presets.apis,
          SwaggerUIStandalonePreset
        ],
        plugins: [
          SwaggerUIBundle.plugins.DownloadUrl
        ],
        layout: "StandaloneLayout"
      });
    };
  </script>
</body>
</html>`;
}
