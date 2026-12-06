import mongoose, { Schema } from 'mongoose';
import { applyIdVirtual } from './plugins/applyIdVirtual.js';

const categorySchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String, trim: true },
    color: { type: String, default: '#6366F1' },
    // Two levels max: a category with a parentId is a subcategory and can
    // never itself be a parent (enforced in products.controller.js, which
    // can see the other categories; the schema alone cannot).
    parentId: { type: Schema.Types.ObjectId, ref: 'Category', default: null },
    // When true, every product in this category (or, by inheritance, in
    // one of its subcategories) must carry per-size stock. sizeProfile
    // decides which sizes are valid: 'ring' = sex-specific ring sizes,
    // 'custom' = free-form labels (S/M/L, shoe sizes, ...).
    requiresSize: { type: Boolean, default: false },
    sizeProfile: { type: String, enum: ['none', 'ring', 'custom'], default: 'none' },
    // When true, products in this category (or, by inheritance, in one
    // of its subcategories) may record main/side stones — e.g.
    // Jewellery › Rings enables ring sizes AND stones. Inheritance
    // mirrors requiresSize exactly: a plain boolean, effective value
    // is child OR parent, so a subcategory cannot opt out of a
    // parent's stone rule. Stones stay optional per product (a plain
    // band has none); the flag only unlocks the stone fields.
    hasStones: { type: Boolean, default: false },
  },
  { timestamps: true }
);

categorySchema.index({ name: 1 });
categorySchema.index({ parentId: 1 });

applyIdVirtual(categorySchema);

export const Category = mongoose.model('Category', categorySchema);
