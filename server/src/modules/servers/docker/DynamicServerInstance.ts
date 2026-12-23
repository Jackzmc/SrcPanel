import { Container, ContainerInspectInfo } from "dockerode"
import { DOCKER_NAME_PREFIX, DockerTemplateConfig } from "./DynamicServerManager.js"
import DockerServer from "./DockerServer.js"

export default class DynamicServerInstance {
    #template: DockerTemplateConfig
    #publicIp: string
    #internalIp?: string
    #port: number
    #container: Container
    #server: DockerServer | null = null

    #startTime: number|null = null

    #init = false

    constructor(template: DockerTemplateConfig, container: Container, publicIp: string, port: number) {
        this.#template = template
        this.#container = container
        this.#publicIp = publicIp
        this.#port = port
    }

    async Init(): Promise<void> {
        if(this.#init) throw new Error("Already initalized")
        this.#init = true

        const state = await this.state()
        const startDateTime = new Date(state.StartedAt).valueOf()
        this.#startTime = startDateTime > 0 ? Math.round(startDateTime / 1000) : null

        const inspect = await this.#container.inspect()
        const network = this.#template.network ? inspect.NetworkSettings.Networks[this.#template.network] : null
        inspect.NetworkSettings.Ports
        // If there is no assigned IP, such as net=host, then fall back to public ip
        // TODO: maybe check bind ip, if it's not 0.0.0.0, then use, otherwise public IP?
        this.#internalIp = network ? network.IPAddress : this.#publicIp ?? this.#template.bindIp
    }

    get StartTime(): number | null {
        return this.#startTime
    }

    get Container() {
        return this.#container
    }
    
    get TemplateId() {
        return this.#template.id
    }

    get PublicIp() { 
        return this.#publicIp
    }

    get InternalIp() {
        return this.#internalIp
    }
    get Port() {
        return this.#port
    }
    get Hostname() {
        return `${this.PublicIp}:${this.Port}`
    }
    get ContainerId() {
        return this.#container.id
    }

    get ContainerName() {
        return `${DOCKER_NAME_PREFIX}-${this.#template.id}-${this.#port}`
    }

    get Server(): DockerServer | null {
        return this.#server ?? null
    }

    async exists() {
        try {
            await this.#container.inspect()
            return true
        } catch(err) {
            return false
        }
    }

    async state(): Promise<ContainerInspectInfo['State']> {
        const inspect = await this.#container.inspect()
        return inspect.State
    }

    async start() {
        await this.#container.start()
        this.#startTime = Math.round(Date.now()/1000)
    }
    async tryStart() {
        try { 
            await this.#container.start()
            return true
        } catch(err) {
            return false
        }
    }

    async stop(force = false) {
        if(force) {
            // Ignore any error killing such as it not running
            return await this.#container.kill().catch(() => {})
        } else {
            return await this.#container.stop()
        }
    }

    async delete() {
        await this.#container.remove()
    }

    async labels() {
        const inspect = await this.#container.inspect()
        return inspect.Config.Labels
    }

    setServer(server: DockerServer | null) {
        this.#server = server
    }
}