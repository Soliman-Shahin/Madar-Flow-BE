/**
 * Accounts, transfers, budgets and vault items are kept by edit time: the newer copy wins. The time comes from the
 * phone, so it is never stored later than now: a fast clock would win over every later change
 * made elsewhere.
 */
export const editTime = (fromPhone: Date): Date =>
  new Date(Math.min(fromPhone.getTime(), Date.now()));

/** Soft delete that is always newer than the copy it removes. For `updateOne` with `updatePipeline`. */
export const softDelete = () => [
  {
    $set: {
      isDeleted: true,
      clientUpdatedAt: {
        $max: [new Date(), { $add: ['$clientUpdatedAt', 1] }],
      },
    },
  },
];
