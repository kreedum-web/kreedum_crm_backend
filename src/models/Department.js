// Departments the admin picks from when adding an employee (instead of typing).
const mongoose = require('mongoose');

const DEFAULTS = [
  'Sales',
  'Accounts',
  'Store & Warehouse',
  'Delivery',
  'Service & Installation',
  'Marketing',
  'Office & Admin',
  'Management',
];

const departmentSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    // Lower-case copy so "sales" and "Sales" count as the same department.
    key: { type: String, required: true, unique: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

departmentSchema.pre('validate', function setKey() {
  if (this.name) this.key = this.name.trim().toLowerCase();
});

departmentSchema.methods.toPublic = function toPublic() {
  return { id: this._id, name: this.name };
};

const Department = mongoose.model('Department', departmentSchema);

// Fills in the default list the first time departments are needed.
async function ensureDefaults() {
  if ((await Department.countDocuments({})) > 0) return;
  for (const name of DEFAULTS) {
    try {
      await Department.create({ name });
    } catch (err) {
      if (err.code !== 11000) throw err; // another request created it at the same moment
    }
  }
}

module.exports = { Department, ensureDefaults, DEFAULTS };
