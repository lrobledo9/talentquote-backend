import express from 'express';
import multer from "multer";
import ImagenController from '../../controllers/ImagenController.js'
import { auth } from '../../middleware/authMiddleware.js';

const route = express.Router();
const storage = multer.memoryStorage();
const upload = multer({ storage });

route.post('/blur', /* auth, */ express.raw({ type: 'image/*', limit: '5mb' }), ImagenController.blur);
route.post('/photo/edit', auth, upload.single('photo'), ImagenController.photoEdit);
route.post('/background', auth, express.raw({ type: 'image/*', limit: '5mb' }), ImagenController.background);

export default route;
