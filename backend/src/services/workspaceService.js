import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import Department from '../models/Department.js';
import User from '../models/User.js';
import Budget from '../models/Budget.js';
import { HttpError } from '../utils/HttpError.js';
import { validateAuth } from '../validators/authValidator.js';
import { toPaise, validateAllocation, summarizeBudget } from '../utils/budgetMath.js';
const validId = id => typeof id === 'string' && /^[a-f\d]{24}$/i.test(id);
async function department(org, id) {
  if (!validId(id)) throw new HttpError(400, 'Select a valid department');
  const result = await Department.findOne({ _id: id, organizationId: org });
  if (!result) throw new HttpError(404, 'Department not found');
  return result;
}
export async function departments(org, user) {
  const filter = { organizationId: org };
  if (user.role === 'manager') {
    if (!user.departmentId) return [];
    filter._id = user.departmentId;
  }
  return Department.find(filter).sort('name');
}
export async function createDepartment(org, body) {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 100) throw new HttpError(400, 'Enter a department name (1–100 characters)');
  try { return await Department.create({ organizationId: org, name, nameKey: name.toLowerCase() }); }
  catch (e) { if (e.code === 11000) throw new HttpError(409, 'Department already exists'); throw e; }
}
export async function employees(org) {
  return User.find({ organizationId: org }).select('name email role active departmentId avatar').populate('departmentId', 'name').sort('name');
}
export async function createEmployee(org, body) {
  const { email, password } = validateAuth(body);
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 100) throw new HttpError(400, 'Enter a valid name');
  if (!['employee','manager','procurement'].includes(body.role)) throw new HttpError(400, 'Invalid employee role');
  const dep = await department(org, body.departmentId);
  try {
    const user = await User.create({ organizationId: org, departmentId: dep._id, name, email, role: body.role, passwordHash: await bcrypt.hash(password, 12) });
    return { _id: user._id, name, email, role: user.role, active: true, departmentId: dep._id };
  } catch(e) { if (e.code === 11000) throw new HttpError(409, 'Email already registered'); throw e; }
}
export async function updateEmployee(org, id, body) {
  if (!validId(id)) throw new HttpError(400, 'Invalid employee ID');
  const user = await User.findOne({ _id: id, organizationId: org, role: { $ne: 'admin' } });
  if (!user) throw new HttpError(404, 'Employee not found');
  if (body.active !== undefined) { if (typeof body.active !== 'boolean') throw new HttpError(400, 'Invalid account status'); user.active = body.active; }
  if (body.role !== undefined) { if (!['employee','manager','procurement'].includes(body.role)) throw new HttpError(400, 'Invalid role'); user.role = body.role; }
  if (body.departmentId !== undefined) user.departmentId = (await department(org, body.departmentId))._id;
  await user.save();
  return { _id: user._id, name: user.name, role: user.role, active: user.active, departmentId: user.departmentId };
}
export async function listBudgets(org, user) {
  const filter = { organizationId: org };
  if (user.role === 'manager') { if (!user.departmentId) return []; filter.departmentId = user.departmentId; }
  const budgets = await Budget.find(filter).populate('departmentId', 'name').sort({ year: -1 });
  return budgets.map(b => ({ _id: b._id, departmentId: b.departmentId, year: b.year, ...summarizeBudget(b) }));
}
export async function saveBudget(org, body) {
  const dep = await department(org, body.departmentId);
  const year = body.year;
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new HttpError(400, 'Enter a year between 2000 and 2100');
  if (!Array.isArray(body.monthlyAmounts) || body.monthlyAmounts.length !== 12) throw new HttpError(400, 'Provide all 12 monthly allocations');
  const annual = toPaise(body.annualAmount);
  const allocations = body.monthlyAmounts.map(toPaise);
  const key = { organizationId: org, departmentId: dep._id, year };
  let budget = await Budget.findOne(key);
  if (!budget) budget = new Budget(key);
  validateAllocation(annual, allocations, budget.months);
  budget.annualAmountPaise = annual;
  budget.months = allocations.map((allocatedPaise, i) => ({ allocatedPaise, committedPaise: budget.months?.[i]?.committedPaise ?? 0, actualPaise: budget.months?.[i]?.actualPaise ?? 0 }));
  try { await budget.save(); }
  catch (e) { if (e.code === 11000 || e instanceof mongoose.Error.VersionError) throw new HttpError(409, 'Budget changed concurrently. Refresh and try again'); throw e; }
  return { _id: budget._id, year, ...summarizeBudget(budget) };
}
