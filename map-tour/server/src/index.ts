import { createApp } from './app.js';
import { env } from './env.js';

createApp().listen(env.apiPort, () => {
  console.log(`map-tour API listening on http://localhost:${env.apiPort}`);
});
