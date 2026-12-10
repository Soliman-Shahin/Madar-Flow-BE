import { StoredReceipt } from '../models/stored-receipt.model';
import logger from './logger.service';

/**
 * A receipt belongs to its transaction: when the transaction is deleted (from
 * any device) the receipt goes with it. A failure here never blocks the delete.
 */
export async function removeReceiptsOfExpense(
  userId: string,
  ids: Array<string | undefined | null>
): Promise<void> {
  const keys = [...new Set(ids.filter((v): v is string => !!v).map(String))];
  if (!keys.length) return;
  try {
    await StoredReceipt.deleteMany({ user: userId, key: { $in: keys } });
  } catch (err) {
    logger.warn('stored receipt cleanup failed', {
      message: (err as Error)?.message,
    });
  }
}
