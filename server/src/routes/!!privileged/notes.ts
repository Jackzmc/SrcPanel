import { FastifyInstance, FastifyPluginOptions, FastifyRequest } from 'fastify';
import { NamespacedMetric } from '../../modules/metrics/influx.js';
import { CreateNoteBodySchema, NoteParamsSchema, UpdateNoteBodySchema, type APICreateNoteRequest, type APINoteParams, type APIUpdateNoteRequest } from '@srcpanel/common/notes/schemas';
import * as NotesRepo from '#/modules/notes/NotesRepo.js'
import { SteamIdParams } from '@srcpanel/common/schemas';

const metric = new NamespacedMetric("notes")

// TODO: Make NotesManager to handle some logic

export default async function routes(fastify: FastifyInstance, opts: FastifyPluginOptions) {
    fastify.post(
        '/:steamid',
        { 
            config: {
                permission: {
                    code: "notes.create",
                }
            },
            schema: { params: SteamIdParams, body: CreateNoteBodySchema } 
        },
        async (req: FastifyRequest<{ Body: APICreateNoteRequest, Params: { steamid: string } }>, reply) => {
            const steamid = req.api.params.steamid()
            const id = await NotesRepo.createNote(fastify.db, steamid.getSteam2RenderedID(), req.user!.steamid2, req.body.content)

            metric.send("created", 1)

            await req.user!.log(steamid, `%client% created note #%id% for %target%`, {
                code: "notes.create",
                metadata: {
                    id,
                    content: req.body.content,
                }
            })

            return {
                id
            }
        }
    )

    fastify.put(
        '/:id',
        { 
            config: {
                permission: {
                    code: "notes.edit",
                }
            },
            schema: { body: UpdateNoteBodySchema, params: NoteParamsSchema }
        },
        async (req: FastifyRequest<{ Body: APIUpdateNoteRequest, Params: APINoteParams }>, reply) => {
            const note = await NotesRepo.getNote(fastify.db, req.params.id)
            if(!note) throw reply.api.errors.notFound("NOTE")

            // Check if they can edit this
            const isCreator = req.user!.equals(note.markedBy.id) 
            const code = req.api.requirePermission("notes.edit", { isCreator })

            await NotesRepo.updateNote(fastify.db, note.id, req.body.content)

            metric.send("updated", 1)
            await req.user!.log(note.client.id, `%client% edited note #%id% for %target%`, {
                code,
                metadata: {
                    id: note.id,
                    oldContent: note.content,
                    newContent: req.body.content,
                }
            })

            return reply.api.noContent()
        }
    )

    fastify.delete(
        '/:id',
        { 
            config: {
                permission: {
                    code: "notes.delete",
                }
            },
            schema: { params: NoteParamsSchema }
        },
        async (req: FastifyRequest<{ Params: APINoteParams }>, reply) => {
            const note = await NotesRepo.getNote(fastify.db, req.params.id)
            if(!note) throw reply.api.errors.notFound("NOTE")

            const isCreator = req.user!.equals(note.markedBy.id) 
            const code = req.api.requirePermission("notes.delete", { isCreator })

            await NotesRepo.deleteNote(fastify.db, req.params.id)

            await req.user!.log(note.client.id, `%client% deleted note #%id% for %target%`, {
                code,
                metadata: {
                    id: req.params.id,
                    markedBy: note.markedBy.id,
                    content: note.content
                }
            })

            return {
                note
            }
        }
    )
}