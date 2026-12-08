import { recordAdminEvent } from '../services/activityService.js';
import * as service from '../services/workspaceService.js';
export const departments = async (req,res) => res.json(await service.departments(req.organizationId, req.user));
export const createDepartment = async (req,res) => { const result=await service.createDepartment(req.organizationId, req.body); await recordAdminEvent(req,'Department created',result.name); res.status(201).json(result); };
export const employees = async (req,res) => res.json(await service.employees(req.organizationId));
export const createEmployee = async (req,res) => { const result=await service.createEmployee(req.organizationId, req.body); await recordAdminEvent(req,'Employee created',`${result.name} · ${result.role}`); res.status(201).json(result); };
export const updateEmployee = async (req,res) => { const result=await service.updateEmployee(req.organizationId, req.params.id, req.body); await recordAdminEvent(req,'Employee updated',`${result.name} · ${result.role} · ${result.active ? "active" : "inactive"}`); res.status(200).json(result); };
export const budgets = async (req,res) => res.json(await service.listBudgets(req.organizationId, req.user));
export const saveBudget = async (req,res) => { const result=await service.saveBudget(req.organizationId, req.body); await recordAdminEvent(req,'Budget allocation saved',`Department ${req.body.departmentId} · ${result.year}`); res.status(200).json(result); };
