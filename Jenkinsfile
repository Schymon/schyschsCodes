pipeline {
    agent any

    options {
        timestamps()
        skipDefaultCheckout(true)
    }

    // Everything sensitive is a Jenkins "password" parameter so you paste it
    // in the UI when you run "Build with Parameters". (Optionally move the
    // recurring ones — Cloudflare token, Docker Hub password — into Jenkins
    // Credentials and use withCredentials() instead.)
    parameters {
        booleanParam(name: 'DEPLOY_WORKER', defaultValue: true,
            description: 'Deploy the Cloudflare Email Worker (only needed when worker/ changes)')
        booleanParam(name: 'SET_WORKER_SECRETS', defaultValue: false,
            description: 'Set/rotate Worker secrets (usually ONCE). Needs INGEST_SECRET + INGEST_URL.')
        booleanParam(name: 'BUILD_IMAGE', defaultValue: true,
            description: 'Build & push the Docker image to Docker Hub')

        password(name: 'CLOUDFLARE_API_TOKEN', defaultValue: '',
            description: 'Cloudflare API token with "Workers Scripts: Edit" (paste each run)')
        string(name: 'CLOUDFLARE_ACCOUNT_ID', defaultValue: '',
            description: 'Optional — only if the API token is NOT scoped to a single account')

        password(name: 'INGEST_SECRET', defaultValue: '',
            description: 'Shared ingest secret (openssl rand -hex 32). Only used when SET_WORKER_SECRETS.')
        string(name: 'INGEST_URL', defaultValue: '',
            description: 'Ingest URL, e.g. https://inbox.example.com/ingest. Only used when SET_WORKER_SECRETS.')

        string(name: 'DOCKERHUB_USERNAME', defaultValue: 'schymon',
            description: 'Docker Hub username')
        password(name: 'DOCKERHUB_PASSWORD', defaultValue: '',
            description: 'Docker Hub password/access token. Only used when BUILD_IMAGE.')
        string(name: 'DOCKER_TAG', defaultValue: 'latest', description: 'Docker image tag')
        choice(name: 'PLATFORM', choices: ['linux/amd64', 'linux/arm64'],
            description: 'Target CPU architecture for the image')
    }

    stages {
        stage('Checkout') {
            steps {
                checkout scm
            }
        }

        stage('Deploy Cloudflare Worker') {
            when { expression { params.DEPLOY_WORKER } }
            steps {
                script {
                    if (!params.CLOUDFLARE_API_TOKEN) {
                        error 'DEPLOY_WORKER is enabled but CLOUDFLARE_API_TOKEN is empty'
                    }
                    def cfEnv = ["CLOUDFLARE_API_TOKEN=${params.CLOUDFLARE_API_TOKEN}"]
                    if (params.CLOUDFLARE_ACCOUNT_ID?.trim()) {
                        cfEnv << "CLOUDFLARE_ACCOUNT_ID=${params.CLOUDFLARE_ACCOUNT_ID.trim()}"
                    }
                    withEnv(cfEnv) {
                        dir('worker') {
                            sh 'npm ci'
                            sh 'npx -y wrangler deploy'
                        }
                    }
                }
            }
        }

        stage('Set Worker secrets') {
            when { expression { params.SET_WORKER_SECRETS } }
            steps {
                script {
                    if (!params.CLOUDFLARE_API_TOKEN) error 'SET_WORKER_SECRETS is enabled but CLOUDFLARE_API_TOKEN is empty'
                    if (!params.INGEST_SECRET)       error 'SET_WORKER_SECRETS is enabled but INGEST_SECRET is empty'
                    if (!params.INGEST_URL)          error 'SET_WORKER_SECRETS is enabled but INGEST_URL is empty'

                    def cfEnv = ["CLOUDFLARE_API_TOKEN=${params.CLOUDFLARE_API_TOKEN}"]
                    if (params.CLOUDFLARE_ACCOUNT_ID?.trim()) {
                        cfEnv << "CLOUDFLARE_ACCOUNT_ID=${params.CLOUDFLARE_ACCOUNT_ID.trim()}"
                    }
                    withEnv(cfEnv + ["INGEST_SECRET=${params.INGEST_SECRET}", "INGEST_URL=${params.INGEST_URL}"]) {
                        dir('worker') {
                            sh 'printf "%s" "$INGEST_SECRET" | npx -y wrangler secret put INGEST_SECRET'
                            sh 'printf "%s" "$INGEST_URL"   | npx -y wrangler secret put INGEST_URL'
                        }
                    }
                }
            }
        }

        stage('Build & push Docker image') {
            when { expression { params.BUILD_IMAGE } }
            steps {
                script {
                    if (!params.DOCKERHUB_PASSWORD) {
                        error 'BUILD_IMAGE is enabled but DOCKERHUB_PASSWORD is empty'
                    }
                }
                withEnv(["DOCKERHUB_USERNAME=${params.DOCKERHUB_USERNAME}",
                         "DOCKERHUB_PASSWORD=${params.DOCKERHUB_PASSWORD}",
                         "DOCKER_TAG=${params.DOCKER_TAG}",
                         "PLATFORM=${params.PLATFORM}"]) {
                    sh '''
                        echo "$DOCKERHUB_PASSWORD" | docker login -u "$DOCKERHUB_USERNAME" --password-stdin
                        docker buildx build --platform "$PLATFORM" \
                            -t "schymon/code-inbox:$DOCKER_TAG" --push .
                    '''
                }
            }
        }
    }
}
