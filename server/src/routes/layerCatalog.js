import express from 'express';
import { verifyToken } from '../middleware/authMiddleware.js';
import { requireOwnCity } from '../middleware/cityScope.js';
import { citySchemaMap } from '../config/cityConfig.js';
import { layerCatalog } from '../services/layerCatalog.js';

const router = express.Router();
router.use('/api/layer-catalog', verifyToken); // before param guard so req.user is set
router.param('city', requireOwnCity);

router.get('/api/layer-catalog/:city', async (req, res) => {
  const city = String(req.params.city).toLowerCase();
  if (!Object.hasOwn(citySchemaMap, city)) return res.status(400).json({ error: 'Unknown city' });
  const { layers, warnings } = await layerCatalog.getCatalog(city);
  res.set('Cache-Control', 'no-store');
  res.json({ city, generatedAt: new Date().toISOString(), source: 'geoserver', layers, warnings });
});

export default router;
