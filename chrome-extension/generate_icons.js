import fs from 'fs';
import path from 'path';

// Valid base64 PNG
const base64Png = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAACXBIWXMAAAsTAAALEwEAmpwYAAAARklEQVR4nO3BAQ0AAADCoPdPbQ43oAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAICXASmUAAGvdT7qAAAAAElFTkSuQmCC';
const buffer = Buffer.from(base64Png, 'base64');

const publicDir = path.resolve(__dirname, 'public');
if (!fs.existsSync(publicDir)) {
  fs.mkdirSync(publicDir, { recursive: true });
}

fs.writeFileSync(path.resolve(publicDir, 'icon16.png'), buffer);
fs.writeFileSync(path.resolve(publicDir, 'icon48.png'), buffer);
fs.writeFileSync(path.resolve(publicDir, 'icon128.png'), buffer);
console.log('Icons generated successfully in public/');
