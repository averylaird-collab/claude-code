import { createApp } from './app.ts';

const port = Number(process.env.PORT) || 3000;
const { server } = createApp();
server.listen(port, () => console.log(`Prizemate running on http://localhost:${port}`));
