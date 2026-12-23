import express from 'express';
import { comboFeedbackEnabled } from '../../../global/commands/g.comboFeedback';

const router = express.Router();

// Public: the website asks this before showing its combo chart feedback form or accepting a submission.
router.get('/', async (_req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json({ enabled: await comboFeedbackEnabled() });
  } catch (error) {
    next(error);
  }
});

export default router;
