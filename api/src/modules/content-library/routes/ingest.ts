import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../../../middleware/auth.js';
import { inKnowledgeWorkspace } from './knowledge.js';
import { dailyIngest, ingestFailures, ingestPins, ingestProgress } from '../ingest/progress.js';

const page = z.object({limit:z.coerce.number().int().min(1).max(200).default(50),
  offset:z.coerce.number().int().min(0).max(2147483647).default(0)});

export async function ingestRoutes(app:FastifyInstance) {
  app.addHook('preHandler',authenticate);
  app.get('/progress',(req,reply)=>inKnowledgeWorkspace(req,reply,ingestProgress));
  app.get('/daily',(req,reply)=>inKnowledgeWorkspace(req,reply,(db,ws)=>{
    const {days}=z.object({days:z.coerce.number().int().min(1).max(366).default(30)}).parse(req.query);
    return dailyIngest(db,ws,days);
  }));
  for (const [path,read] of [['/pins',ingestPins],['/failures',ingestFailures]] as const) {
    app.get(path,(req,reply)=>inKnowledgeWorkspace(req,reply,(db,ws)=>{
      const {limit,offset}=page.parse(req.query);
      return read(db,ws,limit,offset);
    }));
  }
}
