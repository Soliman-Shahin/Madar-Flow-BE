import { withoutServerFlags } from '../shared/category-flags';
import { Category } from '../models/category.model';
import { Types } from 'mongoose';
import { cacheService } from './cache.service';
import { Request } from 'express';
import { AuditAction } from '../models/audit-log.model';
import logger from './logger.service';
import { safeSearchPattern, safeSortField } from '../shared/search';
import { auditAndNotifyStaff } from './audit-notifier.service';
import { revisionUpdate } from '../shared/revision';

export class CategoryService {
  static clearUserCategoryCache(userId: string) {
    cacheService.delByPrefix(`categories:${userId}`);
  }

  static async createCategory(data: any, userId: string, req?: Request) {
    const category = new Category({
      ...withoutServerFlags(data),
      user: userId,
      _syncStatus: 'synced',
      _lastModified: new Date(),
      _version: 1,
      _isDeleted: false,
    });
    const result = await category.save();
    this.clearUserCategoryCache(userId);

    await auditAndNotifyStaff({
      req,
      actorId: userId,
      action: AuditAction.CATEGORY_CREATED,
      notification: {
        title: 'Category Created',
        message: `A new category was created.`,
        type: 'success',
      },
      targetUserId: userId,
      targetResourceType: 'Category',
      targetResourceId: result._id.toString(),
    });

    return result;
  }

  static async getCategories(query: any, userId: string) {
    const cacheKey = `categories:${userId}:query:${JSON.stringify(query)}`;
    const cached = cacheService.get<{ data: any[]; total: number }>(cacheKey);
    if (cached) return cached;

    const { q, type, page = 1, limit = 10, skip, sort = 'order' } = query;
    const filter: Record<string, any> = {
      user: userId,
      _isDeleted: { $ne: true }, // Exclude deleted items from normal queries
    };
    const titlePattern = safeSearchPattern(q);
    if (titlePattern) filter.title = { $regex: titlePattern, $options: 'i' };
    if (type) filter.type = type;
    const sortText: string = typeof sort === 'string' ? sort : 'order';
    const sortField = safeSortField(
      sortText.startsWith('-') ? sortText.substring(1) : sortText,
      'order',
      ['order', 'title', 'type', 'createdAt', 'updatedAt', 'isDefault']
    );
    const sortOrder = sortText.startsWith('-') ? -1 : 1;
    const sortObj: Record<string, 1 | -1> = {
      [sortField]: sortOrder as 1 | -1,
      _id: 1,
    };
    const data = await Category.find(filter)
      .populate('user', 'name')
      .sort(sortObj)
      .skip(
        // the app pages by `skip`, others by `page`
        skip === undefined ? (page - 1) * limit : Math.max(0, Number(skip) || 0)
      )
      .limit(Number(limit));
    const total = await Category.countDocuments(filter);

    const result = { data, total };
    cacheService.set(cacheKey, result, 300); // Cache for 5 minutes
    return result;
  }

  static async getCategoryById(id: string, userId: string) {
    const cacheKey = `categories:${userId}:id:${id}`;
    const cached = cacheService.get<any>(cacheKey);
    if (cached) return cached;

    const category = await Category.findOne({
      _id: id,
      user: userId,
      _isDeleted: { $ne: true },
    }).populate('user', 'name');

    if (category) {
      cacheService.set(cacheKey, category, 300);
    }
    return category;
  }

  static async updateCategory(
    id: string,
    data: any,
    userId: string,
    req?: Request
  ) {
    const updated = await Category.findOneAndUpdate(
      { _id: id, user: userId, _isDeleted: { $ne: true } },
      revisionUpdate(withoutServerFlags(data), { modified: new Date() }),
      { returnDocument: 'after' }
    );
    if (!updated) return null;
    this.clearUserCategoryCache(userId);

    await auditAndNotifyStaff({
      req,
      actorId: userId,
      action: AuditAction.CATEGORY_UPDATED,
      notification: {
        title: 'Category Updated',
        message: `A category was updated.`,
        type: 'info',
      },
      targetUserId: userId,
      targetResourceType: 'Category',
      targetResourceId: id,
    });

    return updated;
  }

  static async deleteCategory(id: string, userId: string, req?: Request) {
    const category = await Category.findOne({ _id: id, user: userId });

    if (!category) {
      return null;
    }

    if (category.isDefault) {
      throw new Error('The default category cannot be deleted.');
    }

    // Soft delete for sync purposes
    const deleted = await Category.findOneAndUpdate(
      { _id: id, user: userId },
      revisionUpdate({}, { _isDeleted: true }),
      { returnDocument: 'after' }
    );
    this.clearUserCategoryCache(userId);

    await auditAndNotifyStaff({
      req,
      actorId: userId,
      action: AuditAction.CATEGORY_DELETED,
      notification: {
        title: 'Category Deleted',
        message: `A category was deleted.`,
        type: 'warn',
      },
      targetUserId: userId,
      targetResourceType: 'Category',
      targetResourceId: id,
    });

    return deleted;
  }

  static async updateOrder(
    categories: { categoryId: string; order: number }[],
    userId: string
  ) {
    const bulkOps = categories.map((category) => ({
      updateOne: {
        filter: {
          _id: new Types.ObjectId(category.categoryId),
          user: new Types.ObjectId(userId),
        },
        update: {
          $set: {
            order: category.order,
            _syncStatus: 'synced',
            _lastModified: new Date(),
          },
          $inc: { _version: 1 },
        } as any,
      },
    }));
    const result = await Category.bulkWrite(bulkOps as any);
    this.clearUserCategoryCache(userId);
    return result;
  }
}
