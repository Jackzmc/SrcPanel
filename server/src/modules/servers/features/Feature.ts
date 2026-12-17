import Logger, { type PinoLogger } from "../../../util/logger.js";
import Server from "../Server.js";

export default abstract class Feature {
    _name: string
    _server: Server
    _log: PinoLogger
    constructor(name: string, server: Server) {
        this._name = name
        this._server = server
        this._log = Logger.child({ name: `Server/${server.id}/${name}`})
    }

    /**
     * Initalize this feature
     */
    abstract init(): Promise<boolean | void>;

    /**
     * Name of the feature
     *
     * @readonly
     * @memberof Feature
     */
    get name() {
        return this._name
    }

    /**
     * Is this feature enabled and working?
     *
     * @abstract
     * @type {boolean}
     * @memberof Feature
     */
    abstract available: boolean;
} 