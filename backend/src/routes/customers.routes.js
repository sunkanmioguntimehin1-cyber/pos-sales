import { Router } from 'express';
import { getCustomers, getCustomer, getCustomerSpendByStaff, createCustomer, updateCustomer, deleteCustomer } from '../controllers/customers.controller.js';
import { authMiddleware, requirePermission } from '../middleware/auth.middleware.js';

const router = Router();

router.use(authMiddleware);

router.get('/', requirePermission('customers:view'), getCustomers);
// Literal segment before '/:customerId', or "analytics" would be read as an id.
router.get('/analytics/spend-by-staff', requirePermission('customers:view'), getCustomerSpendByStaff);
router.post('/', requirePermission('customers:manage'), createCustomer);
router.get('/:customerId', requirePermission('customers:view'), getCustomer);
router.put('/:customerId', requirePermission('customers:manage'), updateCustomer);
router.delete('/:customerId', requirePermission('customers:manage'), deleteCustomer);

export default router;