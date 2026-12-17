import express from 'express';
import { verifyToken } from '../middleware/authMiddleware.js';
import { requireOwnCity } from '../middleware/cityScope.js';
import { citySchemaMap } from '../config/cityConfig.js';
import { layerCatalog } from '../services/layerCatalog.js';
import { ruleCounts } from '../services/ruleCounts.js';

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

router.get('/api/layer-catalog/:city/rule-counts', async (req, res) => {
  const city = String(req.params.city).toLowerCase();
  if (!Object.hasOwn(citySchemaMap, city)) return res.status(400).json({ error: 'Unknown city' });
  const layer = String(req.query.layer || '');
  if (!/^\w+:\w+$/.test(layer)) return res.status(400).json({ error: 'Bad layer' });
  let bbox = null;
  if (req.query.bbox !== undefined) {
    bbox = String(req.query.bbox).split(',').map(Number);
    if (bbox.length !== 4 || !bbox.every(Number.isFinite) || bbox[0] >= bbox[2] || bbox[1] >= bbox[3]) {
      return res.status(400).json({ error: 'Bad bbox' });
    }
  }
  const { layers } = await layerCatalog.getCatalog(city);
  if (!layers.some((l) => l.layerName === layer)) return res.status(404).json({ error: 'Layer not in catalog' });
  res.set('Cache-Control', 'no-store');
  res.json(await ruleCounts.getRuleCounts(layer, bbox));
});

export default router;
