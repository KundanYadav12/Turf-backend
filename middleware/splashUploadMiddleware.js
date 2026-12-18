const multer = require('multer');
const path = require('path');
const fs = require('fs');

const SPLASH_TEMP_DIR = path.join(__dirname, '../uploads/splash/temp');
if (!fs.existsSync(SPLASH_TEMP_DIR)) {
  fs.mkdirSync(SPLASH_TEMP_DIR, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, SPLASH_TEMP_DIR),
  filename: (req, file, cb) => {
    const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    const ext = path.extname(file.originalname || '').toLowerCase();
    cb(null, `splash-${uniqueSuffix}${ext}`);
  }
});

const fileFilter = (req, file, cb) => {
  const allowedMimes = [
    'image/png',
    'image/jpeg',
    'image/jpg',
    'image/webp',
    'image/svg+xml'
  ];
  const ext = path.extname(file.originalname || '').toLowerCase();
  const allowedExts = ['.png', '.jpg', '.jpeg', '.webp', '.svg'];

  if (allowedMimes.includes(file.mimetype) && allowedExts.includes(ext)) {
    cb(null, true);
  } else {
    cb(new Error('Invalid file type. Only PNG, JPG, WEBP, and SVG images are allowed.'), false);
  }
};

const splashUpload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 500 * 1024 // 500 KB max per image
  }
});

module.exports = splashUpload;

